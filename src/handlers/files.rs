use super::{ApiError,ApiResult,require_admin,client_ip,ok_value};
use crate::{state::AppState,auth::sha256_hex};
use axum::{extract::{Query,State},http::HeaderMap,Json};
use serde::Deserialize;
use serde_json::{Value,json};
use std::{fs,io::{Read,Write},path::{Component,Path,PathBuf},sync::Mutex};
use anyhow::{Result,ensure,Context};

const LIMIT:usize=2*1024*1024;
static WRITER:Mutex<()>=Mutex::new(());

#[derive(Deserialize)]
pub struct FileListQuery{#[serde(default)]path:String}
#[derive(Deserialize)]
pub struct FileEditRequest{
 action:String,path:String,
 #[serde(default)] target:String,
 #[serde(default)] content:String,
 #[serde(default)] revision:String,
 #[serde(default)] confirm:bool,
}

fn roots(state:&AppState)->Result<(PathBuf,PathBuf)>{
 let root=if state.full_host_access{PathBuf::from("/")}else{state.layout.sites_dir.canonicalize()?};
 Ok((root,state.layout.data_dir.canonicalize()?.join("recovery")))
}
fn resolve(state:&AppState,raw:&str,create:bool)->Result<PathBuf>{
 let (root,bin)=roots(state)?;
 let p=if raw.is_empty(){if state.full_host_access{state.layout.root.clone()}else{root.clone()}}else{PathBuf::from(raw)};
 ensure!(p.is_absolute()&&!p.components().any(|c|matches!(c,Component::ParentDir)),"invalid path");
 let path=if create{
  let parent=p.parent().context("no parent")?.canonicalize()?;
  parent.join(p.file_name().context("invalid name")?)
 }else{
  ensure!(!fs::symlink_metadata(&p)?.file_type().is_symlink(),"symbolic links cannot be opened");
  p.canonicalize()?
 };
 ensure!(path.starts_with(root)&&!path.starts_with(bin),"outside file workspace");
 #[cfg(windows)] if let Some(name)=path.file_name(){
   ensure!(!name.to_string_lossy().contains(':'),"invalid filename");
 }
 Ok(path)
}
fn text(path:&Path)->Result<String>{
 let metadata=fs::symlink_metadata(path)?;
 ensure!(metadata.is_file()&&metadata.len()<=LIMIT as u64,"only regular UTF-8 files up to 2 MiB");
 let mut value=String::new();
 fs::File::open(path)?.take((LIMIT+1) as u64).read_to_string(&mut value)?;
 ensure!(value.len()<=LIMIT&&!value.contains('\0'),"invalid text file");
 Ok(value)
}
async fn blocking<F>(func:F)->ApiResult where F:FnOnce()->Result<Value>+Send+'static{
 let value=tokio::task::spawn_blocking(func).await.map_err(|e|ApiError::internal(e.to_string()))?
  .map_err(|e|ApiError::bad_request(e.to_string()))?;
 ok_value(value)
}
pub async fn list_files(State(state):State<AppState>,headers:HeaderMap,Query(q):Query<FileListQuery>)->ApiResult{
 require_admin(&state,&headers)?;
 blocking(move||{
  let (root,bin)=roots(&state)?;
  let dir=resolve(&state,&q.path,false)?;
  let mut rows=Vec::new();
  for item in fs::read_dir(&dir)?{
   let item=item?;
   if item.path()==bin{continue}
   let Ok(meta)=item.metadata() else{continue};
   if !meta.is_file()&&!meta.is_dir(){continue}
   let Some(full)=item.path().to_str().map(str::to_owned) else{continue};
   let modified=meta.modified().ok().and_then(|ts|ts.duration_since(std::time::UNIX_EPOCH).ok()).map(|d|d.as_secs()).unwrap_or(0);
   rows.push(json!({"path":full,"name":item.file_name().to_string_lossy(),"is_dir":meta.is_dir(),"size":meta.len(),"modified":modified}));
  }
  rows.sort_by_cached_key(|row|(!row["is_dir"].as_bool().unwrap_or(false),row["name"].as_str().unwrap_or("").to_lowercase()));
  let parent=dir.parent().filter(|p|p.starts_with(&root)).unwrap_or(Path::new(""));
  Ok(json!({"path":dir,"parent":parent,"entries":rows}))
 }).await
}
pub async fn read_file_content(State(state):State<AppState>,headers:HeaderMap,Query(q):Query<FileListQuery>)->ApiResult{
 require_admin(&state,&headers)?;
 blocking(move||{
  let path=resolve(&state,&q.path,false)?;
  let content=text(&path)?;
  Ok(json!({"path":path,"revision":sha256_hex(&content),"size":content.len(),"content":content}))
 }).await
}

fn save_copy(path:&Path,data:&[u8])->Result<()>{
 let mut opts=fs::OpenOptions::new();
 opts.write(true).create_new(true);
 #[cfg(unix)] {use std::os::unix::fs::OpenOptionsExt;opts.mode(0o600);}
 let mut file=opts.open(path)?;
 file.write_all(data)?; file.sync_all()?;
 Ok(())
}
fn keep(bin:&Path,path:&Path,old:Option<&str>)->Result<()>{
 fs::create_dir_all(bin)?;
 ensure!(fs::symlink_metadata(bin)?.is_dir(),"invalid recovery path");
 let id=uuid::Uuid::new_v4().to_string();
 let folder=bin.join(&id);
 fs::create_dir(&folder)?;
 let value=json!({"id":id,"path":path,"time":chrono::Utc::now().timestamp(),"history":old.is_some()});
 save_copy(&folder.join("meta.json"),&serde_json::to_vec(&value)?)?;
 let target=folder.join("data");
 if let Some(body)=old{save_copy(&target,body.as_bytes())?;}else{fs::rename(path,target).context("unable to move to recovery on this filesystem")?;}
 Ok(())
}
fn entry(bin:&Path,id:&str)->Result<Value>{
 ensure!(uuid::Uuid::parse_str(id)?.to_string()==id,"invalid recovery ID");
 let dir=bin.join(id);
 ensure!(fs::symlink_metadata(bin)?.is_dir()&&fs::symlink_metadata(&dir)?.is_dir(),"invalid recovery directory");
 let meta:Value=serde_json::from_str(&text(&dir.join("meta.json"))?)?;
 ensure!(meta["id"].as_str()==Some(id)&&!fs::symlink_metadata(dir.join("data"))?.file_type().is_symlink(),"invalid recovery entry");
 Ok(meta)
}
pub async fn recovery(State(state):State<AppState>,headers:HeaderMap)->ApiResult{
 require_admin(&state,&headers)?;
 blocking(move||{
  let (_,bin)=roots(&state)?;
  let mut rows=Vec::new();
  if bin.try_exists()?{
   for f in fs::read_dir(&bin)?{
    if let Ok(row)=entry(&bin,&f?.file_name().to_string_lossy()){rows.push(row);}
   }
  }
  rows.sort_by_key(|r|std::cmp::Reverse(r["time"].as_i64()));
  Ok(json!(rows))
 }).await
}

fn edit(state:&AppState,req:&FileEditRequest)->Result<()>{
 let _lock=WRITER.lock().map_err(|_|anyhow::anyhow!("file writer unavailable"))?;
 let (root,bin)=roots(state)?;
 if req.action=="restore"{
  let row=entry(&bin,&req.path)?;
  let folder=bin.join(&req.path);
  let target=resolve(state,row["path"].as_str().context("missing path")?,true)?;
  if row["history"].as_bool()==Some(true){
   let name=target.file_name().context("invalid filename")?.to_string_lossy();
   save_copy(&target.with_file_name(format!("{}.restored-{}",name,&req.path[..8])),text(&folder.join("data"))?.as_bytes())?;
  }else{
   ensure!(matches!(fs::symlink_metadata(&target),Err(e) if e.kind()==std::io::ErrorKind::NotFound),"destination already exists");
   fs::rename(folder.join("data"),target)?;
   let _=fs::remove_file(folder.join("meta.json"));
   let _=fs::remove_dir(folder);
  }
  return Ok(())
 }
 ensure!(!req.path.is_empty(),"path required");
 let path=resolve(state,&req.path,matches!(req.action.as_str(),"mkdir"|"create"))?;
 ensure!(path!=root&&!bin.starts_with(&path),"protected directory");
 match req.action.as_str(){
  "mkdir"=>fs::create_dir(path)?,
  "create"=>save_copy(&path,b"")?,
  "save"=>{
    ensure!(req.content.len()<=LIMIT&&!req.content.contains('\0'),"invalid text file");
    let old=text(&path)?;
    ensure!(sha256_hex(&old)==req.revision,"file changed; reopen before saving");
    if old==req.content{return Ok(())}
      #[cfg(unix)] let meta=fs::symlink_metadata(&path)?;
    let tmp=path.with_file_name(format!(".armilore-{}",uuid::Uuid::new_v4()));
    let result=(||->Result<()>{
      save_copy(&tmp,req.content.as_bytes())?;
      #[cfg(unix)] {
       use std::os::unix::fs::{MetadataExt,PermissionsExt};
       ensure!(meta.nlink()==1&&meta.mode()&0o7000==0,"cannot replace linked or special files");
       std::os::unix::fs::chown(&tmp,Some(meta.uid()),Some(meta.gid()))?;
       fs::set_permissions(&tmp,fs::Permissions::from_mode(meta.mode()&0o777))?;
      }
      ensure!(sha256_hex(&text(&path)?)==req.revision,"file changed; reopen before saving");
      keep(&bin,&path,Some(&old))?;
      fs::rename(&tmp,&path)?;
      Ok(())
    })();
    if result.is_err(){let _=fs::remove_file(tmp);}
    result?;
  }
  "rename"=>{
    let target=resolve(state,&req.target,true)?;
    ensure!(matches!(fs::symlink_metadata(&target),Err(e) if e.kind()==std::io::ErrorKind::NotFound),"destination exists");
    fs::rename(path,target)?;
  }
  "delete"=>{ensure!(req.confirm,"confirmation required");keep(&bin,&path,None)?;}
  _=>anyhow::bail!("unsupported file action"),
 }
 Ok(())
}

pub async fn edit_file_entry(State(state):State<AppState>,headers:HeaderMap,Json(req):Json<FileEditRequest>)->ApiResult{
 let user=require_admin(&state,&headers)?;
 blocking(move||{
   let result=edit(&state,&req);
   state.db.log_operation("files",&req.action,&req.path,&user.username,&client_ip(&headers),if result.is_ok(){"success"}else{"failed"});
   result?;
   Ok(json!({"ok":true}))
 }).await
}
