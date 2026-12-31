use super::{
    AdminUser, ApiError, ApiResult, AppState, Deserialize, HeaderMap, Json, State, client_ip, json,
    ok_value,
};
use crate::sites::defaults::Page;

pub(super) async fn read_pages(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let mut items = Vec::new();
    for page in [Page::Static, Page::Php, Page::NotFound] {
        items.push(json!({
            "name":page,
            "content":page.load(&state.db)?,
            "builtin":page.builtin(),
        }));
    }
    ok_value(json!(items))
}

#[derive(Deserialize)]
pub(super) struct PageEdit {
    name: Page,
    content: String,
}

pub(super) async fn save_page(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(edit): Json<PageEdit>,
) -> ApiResult {
    if edit.content.trim().is_empty()
        || edit.content.len() > 256 * 1024
        || edit.content.contains('\0')
    {
        return Err(ApiError::bad_request(
            "expected a non-empty default page up to 256 KiB",
        ));
    }
    edit.name.save(&state.db, &edit.content)?;
    state.db.log_operation(
        "website",
        "save_default_page",
        edit.name.file(),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({"name":edit.name}))
}
