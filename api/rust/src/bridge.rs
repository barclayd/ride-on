//! Small bindings to Worker APIs and existing JS services. Pass JS objects by
//! reference throughout a request, including route geometry and weather arrays.
use js_sys::{Array, Function, Object, Promise, Reflect};
use wasm_bindgen::{intern, prelude::*};
use wasm_bindgen_futures::JsFuture;

pub type Value = JsValue;
pub type Result<T = Value> = std::result::Result<T, Value>;

pub fn get(object: &Value, key: &'static str) -> Value {
    if object.is_null() || object.is_undefined() {
        return Value::UNDEFINED;
    }
    Reflect::get(object, &intern(key).into()).unwrap_or(Value::UNDEFINED)
}

pub fn set(object: &Value, key: &'static str, value: impl Into<Value>) {
    Reflect::set(object, &intern(key).into(), &value.into()).expect("plain response object");
}

pub fn apply(object: &Value, method: &'static str, args: &[Value]) -> Result {
    let function = get(object, method).dyn_into::<Function>()?;
    match args {
        [] => function.call0(object),
        [a] => function.call1(object, a),
        [a, b] => function.call2(object, a, b),
        [a, b, c] => function.call3(object, a, b, c),
        [a, b, c, d] => function.call4(object, a, b, c, d),
        _ => function.apply(object, &args.iter().collect::<Array>()),
    }
}

pub async fn resolve(value: Value) -> Result {
    if value.is_instance_of::<Promise>() {
        JsFuture::from(value.unchecked_into::<Promise>()).await
    } else {
        Ok(value)
    }
}

pub async fn all(values: &[Value]) -> Result<Array> {
    let pending: Array = values.iter().collect();
    Ok(JsFuture::from(Promise::all(&pending))
        .await?
        .unchecked_into())
}

macro_rules! call {
    ($obj:expr, $name:literal $(, $arg:expr)* $(,)?) => {{
        $crate::bridge::apply(&$obj, $name, &[$(wasm_bindgen::JsValue::from($arg)),*])
    }};
}
macro_rules! task {
    ($($arg:tt)*) => { $crate::bridge::resolve(call!($($arg)*)?).await };
}
macro_rules! obj {
    ($($key:literal => $val:expr),* $(,)?) => {{
        let value: wasm_bindgen::JsValue = js_sys::Object::new().into();
        $($crate::bridge::set(&value, $key, $val);)*
        value
    }};
}

pub fn extend(base: &Value, fields: &Value) -> Value {
    Object::assign(
        &Object::assign(&Object::new(), base.unchecked_ref()),
        fields.unchecked_ref(),
    )
    .into()
}

pub struct Request {
    pub host: Value,
    pub env: Value,
    pub db: Value,
    pub raw: Value,
    pub owner: Value,
    pub param: Value,
}

impl Request {
    pub fn new(host: Value) -> Self {
        let env = get(&host, "env");
        let raw = get(&host, "raw");
        let db = get(&env, "ROUTES_DB");
        Self {
            host,
            env,
            db,
            raw,
            owner: Value::UNDEFINED,
            param: Value::UNDEFINED,
        }
    }

    pub fn load(&self, group: &'static str) -> Result<&Self> {
        apply(&self.host, group, &[])?;
        Ok(self)
    }
    pub fn now(&self) -> Result {
        call!(self.host, "now")
    }
    pub fn iso(&self) -> Result {
        call!(self.now()?, "toISOString")
    }
    pub fn header(&self, key: &str) -> Result {
        call!(get(&self.raw, "headers"), "get", key)
    }
    pub fn set_header(&self, key: &str, value: impl Into<Value>) -> Result<()> {
        call!(self.host, "header", key, value.into())?;
        Ok(())
    }
    pub fn error(&self, status: u16, code: &str, message: &str) -> Value {
        call!(self.host, "error", status, code, message).unwrap_or_else(|err| err)
    }
    pub fn missing(&self) -> Value {
        self.error(404, "NOT_FOUND", "Not found")
    }
    pub fn validate(&self, schema: &str, value: &Value) -> Result {
        call!(self.host, "validate", schema, value)
    }
    pub fn id(&self) -> Result {
        self.validate("uuid", &self.param)
    }
    pub fn query(&self, schema: &str) -> Result {
        self.validate(schema, &call!(self.host, "query")?)
    }
    pub async fn body(&self, schema: &str) -> Result {
        self.read(schema, 64_000).await
    }
    pub async fn read(&self, schema: &str, max: u32) -> Result {
        if !self
            .header("Content-Type")?
            .as_string()
            .unwrap_or_default()
            .contains("application/json")
        {
            return Err(self.error(
                415,
                "UNSUPPORTED_MEDIA_TYPE",
                "Content-Type must be application/json",
            ));
        }
        let data = task!(self.host, "read", max)?;
        self.validate(schema, &data)
    }
    pub fn json(&self, value: Value) -> Result {
        self.respond(value, 200)
    }
    pub fn respond(&self, value: Value, status: u16) -> Result {
        call!(self.host, "json", value, status)
    }
    pub fn empty(&self, status: u16) -> Result {
        call!(self.host, "body", Value::NULL, status)
    }

    pub fn statement(&self, sql: &str, args: &[Value]) -> Result {
        statement(&self.db, sql, args)
    }
    pub async fn first(&self, sql: &str, args: &[Value]) -> Result {
        task!(self.statement(sql, args)?, "first")
    }
    pub async fn run(&self, sql: &str, args: &[Value]) -> Result {
        task!(self.statement(sql, args)?, "run")
    }
    pub async fn rows(&self, sql: &str, args: &[Value]) -> Result<Array> {
        let rows = task!(self.statement(sql, args)?, "all")?;
        get(&rows, "results").dyn_into()
    }
}
pub fn number(value: &Value) -> Result<f64> {
    value
        .as_f64()
        .ok_or_else(|| Value::from_str("Expected a number"))
}
pub fn string(value: &Value) -> Result<String> {
    value
        .as_string()
        .ok_or_else(|| Value::from_str("Expected a string"))
}
pub fn coalesce(value: Value, fallback: Value) -> Value {
    if value.is_null() || value.is_undefined() {
        fallback
    } else {
        value
    }
}
pub fn null(value: Value) -> Value {
    coalesce(value, Value::NULL)
}
pub fn array(value: &Value) -> Result<Array> {
    value.clone().dyn_into()
}

pub fn statement(db: &Value, sql: &str, args: &[Value]) -> Result {
    let stmt = call!(db, "prepare", sql)?;
    if args.is_empty() {
        Ok(stmt)
    } else {
        apply(&stmt, "bind", args)
    }
}
