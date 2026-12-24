import { DurableObject } from 'cloudflare:workers';
import large from './large.bin';
import module from './native_scoring.wasm';
import small from './small.bin';

const fixtures = { small, large };
const wasm = new WebAssembly.Instance(module).exports;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class Bench extends DurableObject {
  async alarm() {
    await this.ctx.container.destroy();
  }
  async fetch(request) {
    const container = this.ctx.container;
    const { pathname } = new URL(request.url);
    if (pathname === '/stop') {
      await container.destroy();
      await this.ctx.storage.deleteAlarm();
      return new Response('ok');
    }
    await this.ctx.storage.setAlarm(Date.now() + 90000);
    const [, , threads] = pathname.split('/');
    if (!container.running) {
      container.start();
      const port = container.getTcpPort(8080);
      let ready = false;
      for (let i = 0; i < 300; i++) {
        try {
          const response = await port.fetch('http://container/ready');
          if ((await response.text()) === 'ok') {
            ready = true;
            break;
          }
        } catch {
          if (!container.running) break;
        }
        await sleep(100);
      }
      if (!ready) return new Response('startup failed', { status: 503 });
    }
    // Transfer the full input and output across the container boundary.
    const port = container.getTcpPort(8080);
    return port.fetch(`http://container/${threads}`, {
      method: 'POST',
      body: await request.arrayBuffer(),
    });
  }
}

export default {
  async fetch(request, env) {
    if (
      !env.TOKEN ||
      request.method !== 'POST' ||
      request.headers.get('authorization') !== `Bearer ${env.TOKEN}`
    )
      return new Response(null, { status: 404 });
    const { pathname } = new URL(request.url);
    const colo = request.cf?.colo;
    if (pathname === '/ping') return Response.json({ colo });
    const forward = (body) =>
      env.BENCH.getByName('only').fetch(`https://bench.internal${pathname}`, {
        method: 'POST',
        body,
      });
    if (pathname === '/stop') return forward();
    const match = /^\/(small|large)\/(wasm|batch|1|2|4)$/.exec(pathname);
    if (!match) return new Response(null, { status: 404 });
    const [, size, mode] = match;
    const bytes = fixtures[size];
    let result, us, cores, allocator;
    if (mode === 'wasm' || mode === 'batch') {
      // Worker clocks are frozen during computation. Amortise client timing
      // across identical calls and hash just the final output in both cases.
      const count = mode === 'wasm' ? 1 : size === 'small' ? 101 : 11;
      let n;
      for (let i = 0; i < count; i++) {
        const ptr = wasm.reserve(bytes.byteLength);
        new Uint8Array(wasm.memory.buffer, ptr, bytes.byteLength).set(
          new Uint8Array(bytes),
        );
        n = wasm.score();
      }
      result = new Uint8Array(wasm.memory.buffer, wasm.output(), n);
    } else {
      const response = await forward(bytes);
      if (!response.ok) return response;
      us = response.headers.get('x-us')?.split(',').map(Number);
      allocator = response.headers.get('x-allocator');
      cores = Number(response.headers.get('x-cores'));
      result = new Uint8Array(await response.arrayBuffer());
    }
    const digest = await crypto.subtle.digest('SHA-256', result);
    return Response.json(
      {
        colo,
        us,
        cores,
        allocator,
        bytes: result.length,
        hash: Array.from(new Uint8Array(digest), (v) =>
          v.toString(16).padStart(2, '0'),
        ).join(''),
      },
      { headers: { 'cache-control': 'no-store' } },
    );
  },
};
