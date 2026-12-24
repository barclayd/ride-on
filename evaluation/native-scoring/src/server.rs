// Private, single-client benchmark transport. The Durable Object always sends
// a trusted, fixed-size fixture. Never pass public request bodies through.
use native_scoring::{decode, encode, evaluate};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::time::{Duration, Instant};

fn serve(mut s: TcpStream) -> io::Result<()> {
    s.set_nodelay(true)?;
    s.set_read_timeout(Some(Duration::from_secs(10)))?;
    let mut reader = BufReader::new(&s);
    let mut line = String::new();
    reader.read_line(&mut line)?;
    let path = line.split_whitespace().nth(1).unwrap_or("").to_owned();
    let mut len = 0;
    loop {
        line.clear();
        if reader.read_line(&mut line)? == 0 {
            return Ok(());
        }
        if line == "\r\n" {
            break;
        }
        if let Some((k, v)) = line.split_once(':') {
            if k.eq_ignore_ascii_case("content-length") {
                len = v.trim().parse().unwrap_or(0);
            }
        }
    }
    if path == "/ready" {
        return s.write_all(b"HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: 2\r\n\r\nok");
    }
    let threads = match path.as_str() {
        "/1" => 1,
        "/2" => 2,
        "/4" => 4,
        _ => return Ok(()),
    };
    if len == 0 || len > 2_000_000 {
        return Ok(());
    }
    let mut buffer = vec![0; len];
    reader.read_exact(&mut buffer)?;
    let start = Instant::now();
    let input = decode(&buffer);
    let decoded = start.elapsed().as_micros();
    let result = evaluate(&input, threads);
    let scored = start.elapsed().as_micros();
    let out = encode(&result);
    let total = start.elapsed().as_micros();
    let cores = std::thread::available_parallelism()?.get();
    let allocator = if cfg!(feature = "alternative-allocator") {
        "mimalloc"
    } else {
        "musl"
    };
    write!(s,"HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\nContent-Type: application/octet-stream\r\nX-Us: {},{},{}\r\nX-Allocator: {allocator}\r\nX-Cores: {}\r\n\r\n",out.len(),decoded,scored-decoded,total-scored,cores)?;
    s.write_all(&out)
}
pub fn listen() {
    let listener = TcpListener::bind("0.0.0.0:8080").unwrap();
    for stream in listener.incoming().flatten() {
        let _ = serve(stream);
    }
}
