mod server;
use native_scoring::{decode, encode, evaluate, Input};
use std::{env, fs};
fn main() {
    match env::args().nth(1).as_deref() {
        Some("pack") => {
            for name in ["small", "large"] {
                let json = fs::read(format!("target/{name}.json")).unwrap();
                let input: Input = serde_json::from_slice(&json).unwrap();
                let packed = bincode::serialize(&input).unwrap();
                for n in [1, 2, 4] {
                    let result = encode(&evaluate(&decode(&packed), n));
                    fs::write(format!("target/{name}-{n}.json"), result).unwrap();
                }
                fs::write(format!("target/{name}.bin"), packed).unwrap();
            }
        }
        Some("serve") => server::listen(),
        _ => panic!("expected pack or serve"),
    }
}

#[cfg(all(target_os = "linux", feature = "alternative-allocator"))]
#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;
