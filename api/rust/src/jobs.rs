use crate::bridge::*;
use js_sys::Array;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub async fn scheduled(services: Value, env: Value, time: f64) -> Result<()> {
    all(&[
        call!(services, "dispatchMonitoring", &env)?,
        call!(services, "cleanStravaFlows", get(&env, "ROUTES_DB"))?,
        call!(services, "dispatchImports", &env)?,
        call!(
            services,
            "drainRideWeather",
            &env,
            js_sys::Date::new(&time.into())
        )?,
    ])
    .await?;
    Ok(())
}

async fn consume(services: &Value, env: &Value, batch: &Value, msg: &Value) -> Result<()> {
    if task!(services, "consumeStravaMessage", get(msg, "body"), env)?.is_truthy() {
        call!(msg, "ack")?;
    } else {
        let single = extend(batch, &obj! {"messages"=>Array::of1(msg)});
        task!(services, "consumeMonitoring", single, env)?;
    }
    Ok(())
}

#[wasm_bindgen]
pub async fn queue(services: Value, env: Value, batch: Value) -> Result<()> {
    let messages = Array::from(&get(&batch, "messages"));
    for msg in messages.iter() {
        if consume(&services, &env, &batch, &msg).await.is_err() {
            call!(msg, "retry", obj! {"delaySeconds"=>900})?;
        }
    }
    Ok(())
}
