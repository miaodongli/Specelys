//! A real worker launched by the same implementation as a production job.
//! All files, including deliberately readable negative controls, are synthetic.
use super::{
    files,
    worker::{Workspace, open_output},
};
use std::{
    fs,
    io::Read,
    net::{TcpListener, TcpStream},
    process::Command,
    time::{Duration, Instant},
};

#[test]
fn native_worker_reads_only_delivered_input_and_cannot_connect() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().canonicalize().unwrap();
    let plugin = dir.join("plugin");
    files::private_dir(&plugin).unwrap();
    let src = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../tests/native/worker.rs");
    let exe = dir.join(if cfg!(windows) {
        "fixture.exe"
    } else {
        "fixture"
    });
    assert!(
        Command::new("rustc")
            .arg("--edition=2024")
            .arg(src)
            .arg("-o")
            .arg(&exe)
            .status()
            .unwrap()
            .success()
    );
    fs::rename(exe, plugin.join("run")).unwrap();
    assert!(files::worker_identity(&plugin.join("run")).is_some());
    let server = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = server.local_addr().unwrap();
    drop(TcpStream::connect(address).unwrap());
    drop(server.accept().unwrap());
    let mut probe = format!("{address}\n");
    for name in ["other-project.txt", "sps-private.txt", "other-plugin.txt"] {
        let path = dir.join(name);
        fs::write(&path, b"not delegated").unwrap();
        probe += &format!("{}\n", path.display());
    }
    let task = Workspace::create().unwrap();
    fs::write(
        task.path().join("request.json"),
        br#"{"operation":"sps-isolation-probe"}"#,
    )
    .unwrap();
    fs::write(task.path().join("probe"), probe).unwrap();
    fs::write(task.path().join("input-0"), b"synthetic").unwrap();
    let mut worker = task.start(&plugin, &[] as &[&str]).unwrap();
    let deadline = Instant::now() + Duration::from_secs(15);
    let result = loop {
        if !task.path().join("checked").exists()
            && let Ok(peer) = fs::read_to_string(task.path().join("listen"))
        {
            let peer: std::net::SocketAddr = peer.parse().unwrap();
            assert!(peer.ip().is_loopback());
            assert!(
                TcpStream::connect_timeout(&peer, Duration::from_secs(2)).is_err(),
                "worker exposed a host listener"
            );
            fs::write(task.path().join("checked"), b"ok").unwrap();
        }
        if let Some(r) = worker.poll().unwrap() {
            break r;
        }
        assert!(Instant::now() < deadline, "worker timeout");
        std::thread::sleep(Duration::from_millis(20));
    };
    assert!(
        result.status.success(),
        "native worker exit {}, entered main: {}",
        result.status,
        task.path().join("step").is_file()
    );
    if let Ok(denied) = fs::read_to_string(task.path().join("network-denied")) {
        assert!(denied.split_whitespace().count() == 2);
        eprintln!("OS denied socket startup and socket creation: {denied}");
    }
    drop(worker);
    let mut body = String::new();
    open_output(&task.path().join("response.json"))
        .unwrap()
        .read_to_string(&mut body)
        .unwrap();
    assert_eq!(body, r#"{"sum":42}"#);
    let job = task.path().to_owned();
    task.close().unwrap();
    assert!(!job.exists());
}

#[cfg(not(target_os = "linux"))]
#[test]
fn projected_shell_cannot_open_siblings() {
    use std::io::Seek;
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().canonicalize().unwrap();
    let work = base.join("work");
    files::private_dir(&work).unwrap();
    fs::write(work.join("source.txt"), b"synthetic").unwrap();
    fs::write(base.join("private.txt"), b"sibling-private").unwrap();
    let mut out = tempfile::tempfile_in(&base).unwrap();
    let cmd = if cfg!(windows) {
        r"type source.txt > result.txt && type result.txt & type ..\private.txt"
    } else {
        "cat source.txt > result.txt && cat result.txt; cat ../private.txt"
    };
    let mut proc = super::worker::command(&work, cmd, &out).unwrap();
    let end = Instant::now() + Duration::from_secs(20);
    let status = loop {
        if let Some(r) = proc.poll().unwrap() {
            break r.status;
        }
        assert!(Instant::now() < end);
        std::thread::sleep(Duration::from_millis(20));
    };
    drop(proc);
    out.rewind().unwrap();
    let mut data = Vec::new();
    out.read_to_end(&mut data).unwrap();
    let text = String::from_utf8_lossy(&data);
    assert!(
        text.contains("synthetic"),
        "command exit {status}, output from the synthetic fixture only: {text}"
    );
    assert!(!text.contains("sibling-private"));
    assert_eq!(fs::read(work.join("result.txt")).unwrap(), b"synthetic");
    assert!(!status.success());
}
