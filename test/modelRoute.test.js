import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import handler from '../api/ai.js';
import { describeImage } from '../lib/vision.js';
import { signToken } from '../lib/auth.js';
import {
  DEFAULT_FALLBACK_MODEL,
  DEFAULT_MODEL,
  fallbackModel,
  modelRoute,
  textModel,
  visionModel,
} from '../lib/modelRoute.js';

const SECRET = 'test-secret';

function mockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: undefined,
    ended: false,
    writes: [],
    status(code) {
      this.statusCode = code;
      return this;
    },
    setHeader(k, v) {
      this.headers[k] = v;
      return this;
    },
    json(obj) {
      this.body = obj;
      this.ended = true;
    },
    write(data) {
      this.writes.push(String(data));
      return true;
    },
    end(data) {
      if (data != null && data !== '') this.writes.push(String(data));
      this.ended = true;
    },
  };
}

let ip = 40;
function authedReq(body, method = 'POST') {
  ip += 1;
  return {
    method,
    body,
    headers: {
      authorization: `Bearer ${signToken(SECRET)}`,
      'x-forwarded-for': `203.0.113.${ip}`,
    },
    socket: {},
    on() {},
    off() {},
  };
}

function modelJson(content, model) {
  const payload = { model, choices: [{ message: { content, tool_calls: undefined } }] };
  return {
    ok: true,
    status: 200,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  };
}

describe('OpenRouter model route', () => {
  beforeEach(() => {
    process.env.AUTH_SECRET = SECRET;
    process.env.OPENROUTER_API_KEY = 'sk-test';
    delete process.env.OPENROUTER_MODEL;
    delete process.env.OPENROUTER_VISION_MODEL;
    delete process.env.OPENROUTER_FALLBACK_MODEL;
    delete process.env.UPSTASH_VECTOR_REST_URL;
    delete process.env.UPSTASH_VECTOR_REST_TOKEN;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('defaults text and vision to Gemini 4 Neon and falls back to Grok 4.6', () => {
    expect(textModel()).toBe(DEFAULT_MODEL);
    expect(visionModel()).toBe('google/gemini-4-neon');
    expect(fallbackModel()).toBe(DEFAULT_FALLBACK_MODEL);
    expect(modelRoute(textModel())).toEqual({
      model: 'google/gemini-4-neon',
      models: ['x-ai/grok-4.6'],
    });
  });

  it('keeps OPENROUTER_MODEL and OPENROUTER_FALLBACK_MODEL as overrides', () => {
    process.env.OPENROUTER_MODEL = ' google/gemini-4-hydrogen ';
    process.env.OPENROUTER_FALLBACK_MODEL = 'google/gemini-3.8-flash';
    expect(modelRoute(textModel())).toEqual({
      model: 'google/gemini-4-hydrogen',
      models: ['google/gemini-3.8-flash'],
    });
  });

  it('omits the fallback list when it is disabled or matches the primary', () => {
    process.env.OPENROUTER_FALLBACK_MODEL = 'off';
    expect(modelRoute('google/gemini-4-neon')).toEqual({ model: 'google/gemini-4-neon' });
    process.env.OPENROUTER_FALLBACK_MODEL = 'NONE';
    expect(modelRoute('google/gemini-4-neon').models).toBeUndefined();
    process.env.OPENROUTER_FALLBACK_MODEL = 'google/gemini-4-neon';
    expect(modelRoute('google/gemini-4-neon').models).toBeUndefined();
  });

  it('asks OpenRouter for Neon first, with Grok as the fallback', async () => {
    const bodies = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url, init) => {
        bodies.push(JSON.parse(init.body));
        return modelJson('neon answer', 'google/gemini-4-neon');
      })
    );

    const res = mockRes();
    await handler(
      authedReq({
        messages: [{ role: 'user', content: 'what is the optical budget formula?' }],
        stream: false,
        useKnowledgeBase: true,
        max_tokens: 4000,
      }),
      res
    );

    expect(res.statusCode).toBe(200);
    expect(res.body.choices[0].message.content).toBe('neon answer');
    expect(bodies).toHaveLength(1);
    expect(bodies[0].model).toBe('google/gemini-4-neon');
    expect(bodies[0].models).toEqual(['x-ai/grok-4.6']);
    expect(bodies[0].max_tokens).toBe(4000);
    expect(bodies[0].stream).toBe(false);
    expect(bodies[0].tools.map((t) => t.function.name)).toEqual([
      'set_alarm',
      'calculate_optical_budget',
      'update_notes',
    ]);
    expect(bodies[0].temperature).toBeUndefined();
  });

  it('still streams with the same max_tokens and tool payload', async () => {
    const bodies = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url, init) => {
        bodies.push(JSON.parse(init.body));
        const enc = new TextEncoder();
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n'));
            controller.enqueue(enc.encode('data: [DONE]\n\n'));
            controller.close();
          },
        });
        return {
          ok: true,
          status: 200,
          body: stream,
          text: async () => '',
          json: async () => ({}),
        };
      })
    );

    const res = mockRes();
    await handler(
      authedReq({
        messages: [{ role: 'user', content: 'ping' }],
        stream: true,
        useKnowledgeBase: true,
      }),
      res
    );

    expect(bodies[0].stream).toBe(true);
    expect(bodies[0].model).toBe('google/gemini-4-neon');
    expect(bodies[0].models).toEqual(['x-ai/grok-4.6']);
    expect(bodies[0].max_tokens).toBe(4000);
    expect(bodies[0].tools.length).toBe(3);
    expect(res.writes.join('')).toContain('Hi');
  });

  it('passes through a Grok answer when OpenRouter falls back', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => modelJson('grok answer', 'x-ai/grok-4.6'))
    );
    const res = mockRes();
    await handler(
      authedReq({
        messages: [{ role: 'user', content: 'voltage?' }],
        stream: false,
      }),
      res
    );
    expect(res.statusCode).toBe(200);
    expect(res.body.model).toBe('x-ai/grok-4.6');
    expect(res.body.choices[0].message.content).toBe('grok answer');
  });

  it('uses the vision model for an image turn and for OCR', async () => {
    process.env.OPENROUTER_MODEL = 'google/gemini-4-hydrogen';
    process.env.OPENROUTER_VISION_MODEL = 'google/gemini-4-neon';
    const bodies = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url, init) => {
        bodies.push(JSON.parse(init.body));
        return modelJson('nameplate: 48V', 'google/gemini-4-neon');
      })
    );

    const res = mockRes();
    await handler(
      authedReq({
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'read this' },
              { type: 'image_url', image_url: { url: 'data:image/png;base64,aaaa' } },
            ],
          },
        ],
        stream: false,
        useKnowledgeBase: true,
      }),
      res
    );

    expect(bodies[0].model).toBe('google/gemini-4-neon');
    expect(bodies[0].models).toEqual(['x-ai/grok-4.6']);
    expect(bodies[0].messages.at(-1).content.some((p) => p.type === 'image_url')).toBe(true);
    expect(bodies[0].tools).toBeDefined();

    const text = await describeImage('data:image/png;base64,bbbb', 'rectifier');
    expect(text).toBe('nameplate: 48V');
    expect(bodies[1].model).toBe('google/gemini-4-neon');
    expect(bodies[1].models).toEqual(['x-ai/grok-4.6']);
    expect(bodies[1].messages[0].content.some((p) => p.type === 'image_url')).toBe(true);
  });

  it('reports the configured model on the public health check', async () => {
    const res = mockRes();
    await handler(authedReq(undefined, 'GET'), res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      ok: true,
      configured: true,
      model: 'google/gemini-4-neon',
      fallback: 'x-ai/grok-4.6',
    });
  });
});
