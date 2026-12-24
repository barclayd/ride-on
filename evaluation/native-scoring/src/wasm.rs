use super::*;
use std::cell::RefCell;

thread_local! {
    static INPUT: RefCell<Vec<u8>>=const{RefCell::new(Vec::new())};
    static OUTPUT: RefCell<Vec<u8>>=const{RefCell::new(Vec::new())};
}
#[no_mangle]
pub extern "C" fn reserve(len: usize) -> *mut u8 {
    INPUT.with_borrow_mut(|bytes| {
        bytes.resize(len, 0);
        bytes.as_mut_ptr()
    })
}
#[no_mangle]
pub extern "C" fn score() -> usize {
    let data = INPUT.with_borrow(|bytes| decode(bytes));
    let out = encode(&evaluate(&data, 1));
    let len = out.len();
    OUTPUT.set(out);
    len
}
#[no_mangle]
pub extern "C" fn output() -> *const u8 {
    OUTPUT.with_borrow(|v| v.as_ptr())
}
