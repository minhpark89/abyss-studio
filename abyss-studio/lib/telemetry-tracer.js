import fs from 'node:fs';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {data, nodeId, role} from './config.js';

export function createTelemetryTracer({
  traceFile = path.join(data, 'telemetry/traces.jsonl'),
  otlpEndpoint = process.env.ABYSS_OTLP_ENDPOINT || '',
} = {}) {
  const newTraceId = () => randomBytes(16).toString('hex');
  const newSpanId = () => randomBytes(8).toString('hex');

  function writeSpan(span) {
    fs.mkdirSync(path.dirname(traceFile), {recursive: true});
    fs.appendFileSync(traceFile, JSON.stringify(span) + '\n', 'utf8');
    if (otlpEndpoint) {
      // Optional best-effort OTLP/HTTP JSON forward (e.g., local Arize Phoenix / Langfuse)
      fetch(otlpEndpoint, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          resourceSpans: [{
            resource: {attributes: [
              {key: 'service.name', value: {stringValue: 'abyss-studio'}},
              {key: 'abyss.node_id', value: {stringValue: nodeId}},
              {key: 'abyss.role', value: {stringValue: role}},
            ]},
            scopeSpans: [{
              scope: {name: 'abyss.harness', version: '2.0.0'},
              spans: [{
                traceId: span.trace_id,
                spanId: span.span_id,
                parentSpanId: span.parent_span_id || undefined,
                name: span.name,
                startTimeUnixNano: String(BigInt(span.start_ms) * 1000000n),
                endTimeUnixNano: String(BigInt(span.end_ms) * 1000000n),
                status: {code: span.status === 'error' ? 2 : 1, message: span.error || ''},
                attributes: Object.entries(span.attributes || {}).map(([k, v]) => ({
                  key: k,
                  value: typeof v === 'number' ? {doubleValue: v} : typeof v === 'boolean' ? {boolValue: v} : {stringValue: String(v)},
                })),
              }],
            }],
          }],
        }),
        signal: AbortSignal.timeout(2500),
      }).catch(() => {});
    }
    return span;
  }

  function startSpan(name, {traceId = newTraceId(), parentSpanId = null, attributes = {}} = {}) {
    const startMs = Date.now();
    const spanId = newSpanId();
    return {
      traceId,
      spanId,
      end({status = 'ok', error = null, extra = {}} = {}) {
        const endMs = Date.now();
        return writeSpan({
          trace_id: traceId,
          span_id: spanId,
          parent_span_id: parentSpanId,
          name,
          node_id: nodeId,
          role,
          start_ms: startMs,
          end_ms: endMs,
          duration_ms: Math.max(0, endMs - startMs),
          status,
          error: error ? String(error) : null,
          attributes: {...attributes, ...extra},
          at: new Date(endMs).toISOString(),
        });
      },
    };
  }

  function readRecent(limit = 100) {
    if (!fs.existsSync(traceFile)) return [];
    const lines = fs.readFileSync(traceFile, 'utf8').split(/\r?\n/).filter(Boolean);
    return lines.slice(-limit).map(line => {
      try { return JSON.parse(line); } catch { return null; }
    }).filter(Boolean).reverse();
  }

  function summary(limit = 500) {
    const spans = readRecent(limit);
    const durations = spans.map(s => s.duration_ms).filter(n => typeof n === 'number').sort((a, b) => a - b);
    const pct = p => durations.length ? durations[Math.min(durations.length - 1, Math.floor(durations.length * p))] : null;
    const byName = {};
    let errors = 0;
    for (const s of spans) {
      if (s.status === 'error') errors++;
      byName[s.name] = (byName[s.name] || 0) + 1;
    }
    return {
      total_spans: spans.length,
      error_spans: errors,
      p50_ms: pct(0.5),
      p95_ms: pct(0.95),
      by_name: byName,
      otlp_configured: Boolean(otlpEndpoint),
      trace_file: traceFile,
    };
  }

  return {traceFile, startSpan, writeSpan, readRecent, summary};
}

export const telemetry = createTelemetryTracer();
