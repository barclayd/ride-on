//! Replay the exact batches captured in the untimed Worker parity pass.
//! Only the computation over resident packed inputs is timed.
use ride_batch::{score, TOTALS};
use std::{fs, hint::black_box, time::Instant};

struct Batch {
    input: Vec<f64>,
    output: Vec<f64>,
}

fn read(name: &str) -> Vec<Batch> {
    let bytes = fs::read(format!("target/{name}.bin")).unwrap();
    let (words, rest) = bytes.as_chunks::<8>();
    assert!(rest.is_empty());
    let data: Vec<f64> = words.iter().map(|w| f64::from_le_bytes(*w)).collect();
    let mut tail = data.as_slice();
    let mut batches = Vec::new();
    while let Some((&len, values)) = tail.split_first() {
        let (input, values) = values.split_at(len as usize);
        let (reference, rest) = values.split_at(input[0] as usize * TOTALS);
        let mut output = vec![0.; reference.len()];
        score(input, &mut output);
        for (v, expected) in output.iter().zip(reference) {
            assert!(
                (v - expected).abs() <= 1e-10 * expected.abs().max(1.),
                "{name} native and Wasm totals differ: {v} vs {expected}"
            );
        }
        batches.push(Batch {
            input: input.to_vec(),
            output,
        });
        tail = rest;
    }
    assert!(!batches.is_empty());
    batches
}

fn main() {
    println!("case,round,repeats,ms");
    for name in [
        "steady-3",
        "steady-12",
        "varied-3",
        "varied-12",
        "varied-dense",
    ] {
        let mut batches = read(name);
        let repeats = if name.ends_with("-3") { 50 } else { 3 };
        for round in 0..=30 {
            let started = Instant::now();
            for _ in 0..repeats {
                for batch in &mut batches {
                    score(black_box(&batch.input), black_box(&mut batch.output));
                }
            }
            let ms = started.elapsed().as_secs_f64() * 1000. / repeats as f64;
            if round > 0 {
                println!("{name},{round},{repeats},{ms:.6}");
            }
        }
    }
}
