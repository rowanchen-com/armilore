//! Shared by first-time provisioning and subsequent account management.
use super::{Identity, Privilege, ProfileCreds, postgres, run_mysql};
use anyhow::{Result, bail};

pub(super) async fn mysql_pattern(p: &ProfileCreds, db: &str) -> Result<String> {
    // Database-level grants interpret '_' as a wildcard unless partial revokes are enabled.
    if !db.contains('_') {
        return Ok(db.to_owned());
    }
    let setting = run_mysql(
        p,
        "SHOW GLOBAL VARIABLES WHERE Variable_name = 'partial_revokes';",
    )
    .await?;
    grant_pattern(db, &setting)
}

pub(super) fn grant_pattern(db: &str, setting: &str) -> Result<String> {
    match setting.trim() {
        "partial_revokes\tON" | "partial_revokes\t1" => Ok(db.to_owned()),
        "" | "partial_revokes\tOFF" | "partial_revokes\t0" => Ok(db.replace('_', "\\_")),
        _ => bail!("cannot determine database grant mode"),
    }
}

pub(super) fn postgres_grant(user: &str, db: &str, privilege: Privilege) -> String {
    let (database, schema, sequences) = match privilege {
        Privilege::ReadOnly => ("CONNECT", "USAGE", "SELECT"),
        Privilege::ReadWrite => ("CONNECT", "USAGE", "USAGE, SELECT"),
        Privilege::All => ("ALL PRIVILEGES", "USAGE, CREATE", "ALL PRIVILEGES"),
    };
    // GRANT can emit warnings and still return success when the grantor lacks
    // some grant options. Check effective permissions before committing the role.
    let tables = privilege.tables();
    format!(
        r#"GRANT {database} ON DATABASE "{db}" TO "{user}";
GRANT {schema} ON SCHEMA public TO "{user}";
GRANT {tables} ON ALL TABLES IN SCHEMA public TO "{user}";
GRANT {sequences} ON ALL SEQUENCES IN SCHEMA public TO "{user}";
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT {tables} ON TABLES TO "{user}";
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT {sequences} ON SEQUENCES TO "{user}";
DO $verify$
BEGIN
    IF NOT has_database_privilege('{user}', current_database(), 'CONNECT')
       OR NOT has_schema_privilege('{user}', 'public', 'USAGE')
       OR ('{database}' = 'ALL PRIVILEGES' AND (
           NOT has_database_privilege('{user}', current_database(), 'CREATE')
           OR NOT has_database_privilege('{user}', current_database(), 'TEMPORARY')
           OR NOT has_schema_privilege('{user}', 'public', 'CREATE')))
       OR EXISTS (
           SELECT FROM pg_class c
           CROSS JOIN LATERAL aclexplode(acldefault(
               CASE WHEN c.relkind = 'S' THEN 's'::"char" ELSE 'r'::"char" END, c.relowner
           )) a
           WHERE c.relnamespace = 'public'::regnamespace
             AND c.relkind IN ('r','p','v','m','f','S') AND a.grantee = c.relowner
             AND CASE WHEN c.relkind = 'S' THEN
                 ('{sequences}' = 'ALL PRIVILEGES' OR a.privilege_type = ANY(string_to_array('{sequences}', ', ')))
                    AND NOT has_sequence_privilege('{user}', c.oid, a.privilege_type)
             ELSE
                 ('{tables}' = 'ALL PRIVILEGES' OR a.privilege_type = ANY(string_to_array('{tables}', ', ')))
                    AND NOT has_table_privilege('{user}', c.oid, a.privilege_type)
             END
       ) THEN
        RAISE EXCEPTION 'incomplete grant' USING ERRCODE = 'insufficient_privilege';
    END IF;
END;
$verify$;"#
    )
}

// Report explicit grants only. Role membership, ownership and PUBLIC grants are
// deliberately outside the scope of these database-level actions.
#[derive(serde::Serialize)]
pub(crate) struct Grant {
    scope: String,
    privilege: String,
    objects: u64,
}

const PG_ACLS: &str = r#"
WITH objects(scope,acl) AS (
    SELECT 'database',datacl FROM pg_catalog.pg_database WHERE datname=current_database()
    UNION ALL
    SELECT 'schema',nspacl FROM pg_catalog.pg_namespace WHERE nspname='public'
    UNION ALL
    SELECT CASE WHEN relkind='S' THEN 'sequences' ELSE 'tables' END,relacl
        FROM pg_catalog.pg_class WHERE relnamespace='public'::regnamespace AND relkind IN ('r','p','v','m','f','S')
    UNION ALL
    SELECT CASE WHEN defaclobjtype='S' THEN 'future_sequences' ELSE 'future_tables' END,defaclacl
        FROM pg_catalog.pg_default_acl WHERE defaclnamespace='public'::regnamespace
        AND defaclrole=(SELECT oid FROM pg_catalog.pg_roles WHERE rolname=current_user)
        AND defaclobjtype IN ('r','S')
)
SELECT scope,a.privilege_type,count(*) FROM objects
CROSS JOIN LATERAL pg_catalog.aclexplode(acl) a
"#;

pub(super) async fn direct(p: &ProfileCreds, id: &Identity, db: &str) -> Result<Vec<Grant>> {
    let rows = if let Some(oid) = id.role_id {
        let sql = format!(
            "SET LOCAL search_path=pg_catalog; {PG_ACLS} WHERE a.grantee={oid} GROUP BY 1,2 ORDER BY 1,2;"
        );
        postgres(p, db, &sql, true).await?
    } else {
        let encoded = hex::encode_upper(mysql_pattern(p, db).await?);
        let account = hex::encode_upper(id.mysql_name()?);
        let sql = format!("USE `{db}`;
            SELECT 'database',PRIVILEGE_TYPE,1 FROM information_schema.SCHEMA_PRIVILEGES
            WHERE HEX(GRANTEE)='{account}' AND HEX(TABLE_SCHEMA)='{encoded}' ORDER BY PRIVILEGE_TYPE;");
        run_mysql(p, &sql).await?
    };
    rows.lines()
        .map(|row| {
            let fields: Vec<_> = row.split('\t').collect();
            let [scope, privilege, count] = fields.as_slice() else {
                bail!("invalid account privileges")
            };
            Ok(Grant {
                scope: (*scope).into(),
                privilege: (*privilege).into(),
                objects: count.parse()?,
            })
        })
        .collect()
}

pub(super) fn postgres_revoke(user: &str, oid: u32, db: &str) -> String {
    format!(
        r#"
DO $guard$
BEGIN
    IF EXISTS (SELECT FROM pg_database WHERE datname=current_database() AND datdba={oid})
        OR EXISTS (SELECT FROM pg_namespace WHERE nspname='public' AND nspowner={oid})
        OR EXISTS (SELECT FROM pg_class WHERE relnamespace='public'::regnamespace AND relowner={oid}) THEN
        RAISE EXCEPTION 'role owns objects';
    END IF;
END;
$guard$;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL PRIVILEGES ON TABLES FROM "{user}";
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL PRIVILEGES ON SEQUENCES FROM "{user}";
REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM "{user}";
REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM "{user}";
REVOKE ALL PRIVILEGES ON SCHEMA public FROM "{user}";
REVOKE ALL PRIVILEGES ON DATABASE "{db}" FROM "{user}";
DO $verify$
BEGIN
    IF EXISTS ({PG_ACLS} WHERE a.grantee={oid} GROUP BY 1,2) THEN
        RAISE EXCEPTION 'incomplete revoke';
    END IF;
END;
$verify$;"#
    )
}
