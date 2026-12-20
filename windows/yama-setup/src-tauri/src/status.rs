//! Server health for the tray and the status page. The probe is sent with each poll
//! (`bash -s`), so nothing extra has to be installed on the server for it.

use anyhow::Result;
use serde_json::Value;

use crate::ssh::{Auth, Conn};
use crate::store;

pub const SCRIPT: &str = include_str!("../../../../server/yama-status.sh");

pub async fn fetch() -> Result<Value> {
    let srv = store::load().ok_or_else(|| anyhow::anyhow!("No Yama server set up on this PC yet."))?;
    let key = store::key()?;
    let c = Conn::connect(&srv.host, srv.port, &srv.user, Auth::Key(&key), Some(srv.host_key.clone())).await?;
    let out = c.run_streaming("bash -s", Some(SCRIPT.as_bytes()), |_, _| {}).await?;
    c.close().await;
    let mut v: Value = serde_json::from_str(out.stdout.trim())
        .map_err(|e| anyhow::anyhow!("status probe gave bad output ({e}): {}", out.stderr.trim()))?;
    if let (Some(url), Value::Object(m)) = (v.get("ui_url").cloned(), &mut v) {
        if !url.is_null() {
            let mut s = srv.clone();
            s.ui_url = url.as_str().map(|x| x.to_string());
            let _ = store::save(&s);
        }
        m.insert("host".into(), Value::String(srv.host));
    }
    Ok(v)
}
