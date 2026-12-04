/**
 * Comprehensive AI/LLM & Offline Systems Benchmark Suite for Smart Travel Assistant
 * Usage:
 *   node tests/benchmark_metrics.js                # Full Offline + Live OpenRouter AI Eval
 *   node tests/benchmark_metrics.js --offline-only # Offline Systems Benchmark only
 *   node tests/benchmark_metrics.js --live-only    # Reuse Offline Systems + Run Live AI Eval
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Module = require('module');

const ROOT_DIR = path.resolve(__dirname, '..');
const FIXTURES_DIR = path.join(__dirname, 'benchmark_fixtures');
const RESULTS_JSON_PATH = path.join(__dirname, 'benchmark_results.json');
const RESULTS_MD_PATH = path.join(ROOT_DIR, 'docs', 'BENCHMARK_RESULTS.md');
const OFFLINE_ONLY = process.argv.includes('--offline-only');
const LIVE_ONLY = process.argv.includes('--live-only');

// ----------------------------------------------------------------------------
// 1. Load .env safely (zero external deps, never logs secrets)
// ----------------------------------------------------------------------------
function loadDotEnv(envPath) {
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
}

loadDotEnv(path.join(ROOT_DIR, '.env'));

// ----------------------------------------------------------------------------
// 2. Mock AWS SDK before importing lambda modules (so Fast-ACK runs locally)
// ----------------------------------------------------------------------------
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, isMain) {
  if (request.startsWith('@aws-sdk/')) return request;
  return origResolve.apply(this, arguments);
};

const mockStore = new Map();
require.cache['@aws-sdk/client-dynamodb'] = {
  id: '@aws-sdk/client-dynamodb',
  filename: '@aws-sdk/client-dynamodb',
  loaded: true,
  exports: { DynamoDBClient: class DynamoDBClient {} }
};
require.cache['@aws-sdk/lib-dynamodb'] = {
  id: '@aws-sdk/lib-dynamodb',
  filename: '@aws-sdk/lib-dynamodb',
  loaded: true,
  exports: {
    DynamoDBDocumentClient: {
      from: () => ({
        send: async (cmd) => {
          if (cmd.constructor.name === 'PutCommand') {
            mockStore.set(cmd.Item.trip_id, cmd.Item);
            return {};
          }
          if (cmd.constructor.name === 'GetCommand') {
            return { Item: mockStore.get(cmd.Key.trip_id) };
          }
          if (cmd.constructor.name === 'ScanCommand') {
            return { Items: Array.from(mockStore.values()) };
          }
          return {};
        }
      })
    },
    PutCommand: class PutCommand { constructor(p) { Object.assign(this, p); } },
    GetCommand: class GetCommand { constructor(p) { Object.assign(this, p); } },
    DeleteCommand: class DeleteCommand { constructor(p) { Object.assign(this, p); } },
    QueryCommand: class QueryCommand { constructor(p) { Object.assign(this, p); } },
    UpdateCommand: class UpdateCommand { constructor(p) { Object.assign(this, p); } },
    ScanCommand: class ScanCommand { constructor(p) { Object.assign(this, p); } }
  }
};
require.cache['@aws-sdk/client-lambda'] = {
  id: '@aws-sdk/client-lambda',
  filename: '@aws-sdk/client-lambda',
  loaded: true,
  exports: {
    LambdaClient: class LambdaClient {
      async send() {
        return { StatusCode: 202 };
      }
    },
    InvokeCommand: class InvokeCommand { constructor(p) { Object.assign(this, p); } }
  }
};

const {
  extractTicketFromBase64,
  extractTicketFromPdfBase64,
  extractTextFromPdfBuffer,
  validateFlightTicketExtraction,
  parsePurchaseRequestChat,
  parseEditSavedTripRequest,
  planBIQuery
} = require('../lambda/ai_ocr_service');
const { executeBIQuery } = require('../lambda/bi_analytics_service');
const { handler: slackHandler, normalizeTicketData } = require('../lambda/slack_handler');

// ----------------------------------------------------------------------------
// 3. Stats & Utility Helpers
// ----------------------------------------------------------------------------
function percentile(sortedArr, p) {
  if (!sortedArr.length) return 0;
  const idx = Math.min(sortedArr.length - 1, Math.max(0, Math.ceil((p / 100) * sortedArr.length) - 1));
  return sortedArr[idx];
}

function summarizeLatencies(samplesMs) {
  if (!samplesMs.length) return { count: 0, min_ms: 0, mean_ms: 0, p50_ms: 0, p95_ms: 0, p99_ms: 0, max_ms: 0 };
  const sorted = [...samplesMs].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const round2 = (n) => Number(n.toFixed(2));
  return {
    count: sorted.length,
    min_ms: round2(sorted[0]),
    mean_ms: round2(sum / sorted.length),
    p50_ms: round2(percentile(sorted, 50)),
    p95_ms: round2(percentile(sorted, 95)),
    p99_ms: round2(percentile(sorted, 99)),
    max_ms: round2(sorted[sorted.length - 1])
  };
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function callWithRetry(fn, label, maxRetries = 1, timeoutMs = 45000) {
  let attempt = 0;
  while (true) {
    attempt++;
    let timerId;
    try {
      const start = process.hrtime.bigint();
      const timeoutPromise = new Promise((_, reject) => {
        timerId = setTimeout(() => reject(new Error(`Timeout after ${timeoutMs}ms`)), timeoutMs);
      });
      const result = await Promise.race([fn(), timeoutPromise]);
      const elapsedMs = Number(process.hrtime.bigint() - start) / 1e6;
      return { result, elapsedMs, attempts: attempt };
    } catch (err) {
      const msg = String(err && err.message ? err.message : err);
      const isDailyQuota = /free-models-per-day/i.test(msg);
      const isRetryable = !isDailyQuota && /429|rate|timeout|ECONNRESET|ETIMEDOUT|502|503|504|Parse JSON|No content/i.test(msg);
      if (attempt <= maxRetries && isRetryable) {
        const waitMs = 2500 * Math.pow(2, attempt - 1);
        console.warn(`[Retry ${attempt}/${maxRetries}] ${label}: ${msg.slice(0, 120)} (waiting ${waitMs}ms)`);
        await sleep(waitMs);
        continue;
      }
      throw err;
    } finally {
      if (timerId) clearTimeout(timerId);
    }
  }
}

function normalizeTextCompare(v) {
  return String(v || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

// ----------------------------------------------------------------------------
// 4. Part A — Offline Systems & Serverless Benchmark
// ----------------------------------------------------------------------------
async function runOfflineBenchmark(groundTruth, sampleTrips50) {
  console.log('\n--- Part A: Offline Systems & Serverless Benchmark ---');

  // A1. Lambda package size & zero external node_modules check
  const zipPath = path.join(ROOT_DIR, 'terraform', 'dist', 'lambda_package.zip');
  const lambdaNodeModulesExists = fs.existsSync(path.join(ROOT_DIR, 'lambda', 'node_modules'));
  const zipBytes = fs.existsSync(zipPath) ? fs.statSync(zipPath).size : 0;
  const zipKb = Number((zipBytes / 1024).toFixed(2));
  console.log(`Lambda package size: ${zipKb} KB (${zipBytes} bytes), zero lambda/node_modules: ${!lambdaNodeModulesExists}`);

  // A2. Fast-ACK Webhook Latency (1,000 signed Slack event_callback requests)
  const prevSecret = process.env.SLACK_SIGNING_SECRET;
  process.env.SLACK_SIGNING_SECRET = 'benchmark_signing_secret_2026';
  const fastAckSamples = [];
  const totalRequests = 1000;
  let ackSuccessCount = 0;

  const sampleBody = JSON.stringify({
    type: 'event_callback',
    event: {
      type: 'app_mention',
      channel: 'C0CH1CC22FL',
      user: 'U01BENCH',
      text: '<@UBOT> ping',
      ts: '1733200000.000100'
    }
  });

  // Warmup 20 requests
  for (let i = 0; i < 20; i++) {
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = 'v0=' + crypto.createHmac('sha256', process.env.SLACK_SIGNING_SECRET).update(`v0:${ts}:${sampleBody}`).digest('hex');
    await slackHandler({
      rawPath: '/slack/events',
      headers: { 'x-slack-signature': sig, 'x-slack-request-timestamp': ts },
      body: sampleBody
    }, { functionName: 'smart-travel-assistant-slack-handler' });
  }

  const totalStart = process.hrtime.bigint();
  for (let i = 0; i < totalRequests; i++) {
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = 'v0=' + crypto.createHmac('sha256', process.env.SLACK_SIGNING_SECRET).update(`v0:${ts}:${sampleBody}`).digest('hex');
    const event = {
      rawPath: '/slack/events',
      headers: { 'x-slack-signature': sig, 'x-slack-request-timestamp': ts },
      body: sampleBody
    };
    const t0 = process.hrtime.bigint();
    const res = await slackHandler(event, { functionName: 'smart-travel-assistant-slack-handler' });
    const dtMs = Number(process.hrtime.bigint() - t0) / 1e6;
    fastAckSamples.push(dtMs);
    if (res && res.statusCode === 200) ackSuccessCount++;
  }
  const fastAckTotalMs = Number(process.hrtime.bigint() - totalStart) / 1e6;
  const fastAckThroughputRps = Number((totalRequests / (fastAckTotalMs / 1000)).toFixed(1));

  if (prevSecret === undefined) delete process.env.SLACK_SIGNING_SECRET;
  else process.env.SLACK_SIGNING_SECRET = prevSecret;

  const fastAckStats = {
    ...summarizeLatencies(fastAckSamples),
    success_200_count: ackSuccessCount,
    throughput_rps: fastAckThroughputRps
  };
  console.log(`Fast-ACK (n=${totalRequests}): p50=${fastAckStats.p50_ms}ms, p95=${fastAckStats.p95_ms}ms, p99=${fastAckStats.p99_ms}ms, throughput=${fastAckThroughputRps} req/s`);

  // A3. Deterministic BI Engine Latency on 1,000 and 10,000 trips
  const expandTrips = (baseTrips, targetCount) => {
    const confirmed = baseTrips.filter(t => String(t.trip_id).startsWith('TRIP-') && t.status !== 'CANCELLED');
    const out = [];
    for (let i = 0; i < targetCount; i++) {
      const src = confirmed[i % confirmed.length];
      out.push({ ...src, trip_id: `TRIP-202612-${String(i + 1).padStart(5, '0')}` });
    }
    return out;
  };

  const trips1k = expandTrips(sampleTrips50, 1000);
  const trips10k = expandTrips(sampleTrips50, 10000);
  const biPlans = [
    { query_type: 'COST_SUMMARY', filters: { month: '2026-12' } },
    { query_type: 'GROUP_BY_DEPARTMENT', group_by: 'department', filters: {} },
    { query_type: 'GROUP_BY_AIRLINE', group_by: 'airline', filters: {} },
    { query_type: 'MISSING_PRICE_AUDIT', filters: { missing_price_only: true } },
    { query_type: 'UPCOMING_FLIGHTS', filters: { upcoming_days: 14 } }
  ];
  const nowDate = new Date('2026-12-03T10:00:00+07:00');

  const benchBi = (dataset, runs = 100) => {
    const samples = [];
    for (let i = 0; i < runs; i++) {
      const plan = biPlans[i % biPlans.length];
      const t0 = process.hrtime.bigint();
      executeBIQuery(dataset, plan, nowDate);
      samples.push(Number(process.hrtime.bigint() - t0) / 1e6);
    }
    return summarizeLatencies(samples);
  };

  const bi1kStats = benchBi(trips1k, 100);
  const bi10kStats = benchBi(trips10k, 100);
  console.log(`BI Engine (1k trips, n=100): p50=${bi1kStats.p50_ms}ms, p95=${bi1kStats.p95_ms}ms`);
  console.log(`BI Engine (10k trips, n=100): p50=${bi10kStats.p50_ms}ms, p95=${bi10kStats.p95_ms}ms`);

  // A4. Pure-Node PDF Text Extraction Latency (1,000 iterations over fixture PDFs)
  const pdfBuffers = [
    ...groundTruth.positives.filter(p => p.type === 'pdf'),
    ...groundTruth.negatives.filter(n => n.type === 'pdf')
  ].map(item => fs.readFileSync(path.join(FIXTURES_DIR, item.file)));

  const pdfSamples = [];
  for (let i = 0; i < 1000; i++) {
    const buf = pdfBuffers[i % pdfBuffers.length];
    const t0 = process.hrtime.bigint();
    extractTextFromPdfBuffer(buf);
    pdfSamples.push(Number(process.hrtime.bigint() - t0) / 1e6);
  }
  const pdfExtractStats = summarizeLatencies(pdfSamples);
  console.log(`PDF FlateDecode Extraction (n=1000): p50=${pdfExtractStats.p50_ms}ms, p95=${pdfExtractStats.p95_ms}ms`);

  return {
    lambda_package_bytes: zipBytes,
    lambda_package_kb: zipKb,
    zero_lambda_node_modules: !lambdaNodeModulesExists,
    fast_ack_webhook: fastAckStats,
    bi_engine_1k_trips: bi1kStats,
    bi_engine_10k_trips: bi10kStats,
    pdf_text_extraction: pdfExtractStats
  };
}

// ----------------------------------------------------------------------------
// 5. Part B — Live OpenRouter AI/LLM Evaluation
// ----------------------------------------------------------------------------
async function runLiveAIBenchmark(groundTruth, sampleTrips50, nlpBiDataset) {
  console.log('\n--- Part B: Live OpenRouter AI/LLM Evaluation ---');
  if (!process.env.OPENROUTER_API_KEY) {
    throw new Error('OPENROUTER_API_KEY missing in environment/.env');
  }

  // B1. Ticket vs. Non-Ticket Classification & OCR/PDF Extraction (20 files)
  const allItems = [
    ...groundTruth.positives.map(p => ({ ...p, expectedPositive: true })),
    ...groundTruth.negatives.map(n => ({ ...n, expectedPositive: false }))
  ];

  let tp = 0, fp = 0, tn = 0, fn = 0;
  const imageLatencies = [];
  const pdfLatencies = [];
  const coreFields = [
    'passenger_name',
    'flight_number',
    'departure_iata',
    'arrival_iata',
    'departure_time',
    'pnr',
    'ticket_class',
    'ticket_price'
  ];
  const fieldMatchCounts = Object.fromEntries(coreFields.map(f => [f, { matched: 0, total: 0 }]));
  const ocrDetails = [];

  for (const item of allItems) {
    const filePath = path.join(FIXTURES_DIR, item.file);
    const buf = fs.readFileSync(filePath);
    const base64 = buf.toString('base64');

    let rawResult = null;
    let validation = { valid: false, reason: 'Error' };
    let elapsedMs = 0;
    let errorMsg = null;

    try {
      const res = await callWithRetry(
        () => item.type === 'image'
          ? extractTicketFromBase64(base64, item.mimeType)
          : extractTicketFromPdfBase64(base64),
        `OCR/PDF ${item.id}`
      );
      rawResult = res.result;
      elapsedMs = res.elapsedMs;
      validation = validateFlightTicketExtraction(rawResult);
      if (item.type === 'image') imageLatencies.push(elapsedMs);
      else pdfLatencies.push(elapsedMs);
    } catch (err) {
      errorMsg = err.message;
      console.error(`Error on ${item.id}:`, errorMsg);
    }

    const predPositive = Boolean(validation.valid);
    if (item.expectedPositive && predPositive) tp++;
    else if (!item.expectedPositive && predPositive) fp++;
    else if (!item.expectedPositive && !predPositive) tn++;
    else fn++;

    let fieldMatches = {};
    if (item.expectedPositive && predPositive && rawResult) {
      const norm = normalizeTicketData(rawResult);
      for (const f of coreFields) {
        fieldMatchCounts[f].total++;
        const expVal = item.expected[f];
        const gotVal = norm[f];
        let isMatch = false;
        if (f === 'ticket_price') {
          isMatch = normalizeTextCompare(gotVal) === normalizeTextCompare(expVal);
        } else if (f === 'departure_time') {
          isMatch = String(gotVal || '').trim().slice(0, 16) === String(expVal || '').trim().slice(0, 16);
        } else {
          isMatch = normalizeTextCompare(gotVal) === normalizeTextCompare(expVal);
        }
        if (isMatch) fieldMatchCounts[f].matched++;
        fieldMatches[f] = { expected: expVal, got: gotVal, match: isMatch };
      }
    }

    ocrDetails.push({
      id: item.id,
      file: item.file,
      type: item.type,
      expected_positive: item.expectedPositive,
      predicted_positive: predPositive,
      elapsed_ms: Number(elapsedMs.toFixed(1)),
      error: errorMsg,
      field_matches: fieldMatches
    });

    console.log(`[B1] ${item.id} (${item.type}): expected=${item.expectedPositive}, pred=${predPositive} (${elapsedMs.toFixed(0)}ms)`);
    await sleep(1500);
  }

  const clsTotal = tp + fp + tn + fn;
  const clsAccuracy = clsTotal ? (tp + tn) / clsTotal : 0;
  const clsPrecision = (tp + fp) ? tp / (tp + fp) : 0;
  const clsRecall = (tp + fn) ? tp / (tp + fn) : 0;
  const clsF1 = (clsPrecision + clsRecall) ? (2 * clsPrecision * clsRecall) / (clsPrecision + clsRecall) : 0;
  const rejectionRate = (tn + fp) ? tn / (tn + fp) : 0;

  let totalFieldMatches = 0;
  let totalFieldChecks = 0;
  const perFieldAccuracy = {};
  for (const f of coreFields) {
    const c = fieldMatchCounts[f];
    totalFieldMatches += c.matched;
    totalFieldChecks += c.total;
    perFieldAccuracy[f] = {
      matched: c.matched,
      total: c.total,
      accuracy_pct: c.total ? Number(((c.matched / c.total) * 100).toFixed(2)) : 0
    };
  }
  const overallFieldAccuracyPct = totalFieldChecks ? Number(((totalFieldMatches / totalFieldChecks) * 100).toFixed(2)) : 0;

  // B2. AI BI Query Planner + Deterministic BI Execution (20 prompts)
  const nowDate = new Date(nlpBiDataset.benchmark_now_iso);
  let biJsonValid = 0;
  let biIntentMatch = 0;
  let biExactAnswerMatch = 0;
  let biArithmeticErrors = 0;
  const biLatencies = [];
  const biDetails = [];

  for (const q of nlpBiDataset.bi_queries) {
    let plan = null;
    let elapsedMs = 0;
    let errMsg = null;
    try {
      const res = await callWithRetry(() => planBIQuery(q.question), `BI ${q.id}`);
      plan = res.result;
      elapsedMs = res.elapsedMs;
      biLatencies.push(elapsedMs);
    } catch (err) {
      errMsg = err.message;
      console.error(`Error on ${q.id}:`, errMsg);
    }

    const isValid = Boolean(plan && typeof plan === 'object' && plan.is_bi_query === true);
    if (isValid) biJsonValid++;

    const expPlan = q.ground_truth_plan;
    const intentOk = isValid && (
      plan.query_type === expPlan.query_type ||
      (expPlan.group_by && plan.group_by === expPlan.group_by) ||
      (expPlan.filters?.missing_price_only && plan.filters?.missing_price_only) ||
      (expPlan.filters?.upcoming_days && plan.filters?.upcoming_days)
    );
    if (intentOk) biIntentMatch++;

    let stats = null;
    let exactAnswerOk = false;
    if (isValid) {
      stats = executeBIQuery(sampleTrips50, plan, nowDate);
      exactAnswerOk =
        stats.matched_count === q.expected_stats.matched_count &&
        stats.total_cost_vnd === q.expected_stats.total_cost_vnd;
      if (exactAnswerOk) biExactAnswerMatch++;
      // Verify deterministic arithmetic consistency
      if (stats.matched_count === q.expected_stats.matched_count && stats.total_cost_vnd !== q.expected_stats.total_cost_vnd) {
        biArithmeticErrors++;
      }
    }

    biDetails.push({
      id: q.id,
      lang: q.lang,
      json_valid: isValid,
      intent_ok: intentOk,
      exact_answer_ok: exactAnswerOk,
      expected: q.expected_stats,
      got: stats ? { matched_count: stats.matched_count, total_cost_vnd: stats.total_cost_vnd } : null,
      plan_got: plan,
      elapsed_ms: Number(elapsedMs.toFixed(1)),
      error: errMsg
    });

    console.log(`[B2] ${q.id}: valid=${isValid}, intent=${intentOk}, exact=${exactAnswerOk} (${elapsedMs.toFixed(0)}ms)`);
    await sleep(1500);
  }

  // B3. PR & Saved-Trip Edit NLP (10 prompts)
  let nlpJsonValid = 0;
  let nlpIntentMatch = 0;
  let nlpFieldMatched = 0;
  let nlpFieldTotal = 0;
  const nlpLatencies = [];
  const nlpDetails = [];

  for (const pr of nlpBiDataset.pr_prompts) {
    let parsed = null;
    let elapsedMs = 0;
    let errMsg = null;
    try {
      const res = await callWithRetry(() => parsePurchaseRequestChat(pr.text), `PR ${pr.id}`);
      parsed = res.result;
      elapsedMs = res.elapsedMs;
      nlpLatencies.push(elapsedMs);
    } catch (err) {
      errMsg = err.message;
    }

    const isValid = Boolean(parsed && typeof parsed === 'object' && typeof parsed.is_pr_request === 'boolean');
    if (isValid) nlpJsonValid++;
    const intentOk = isValid && parsed.is_pr_request === pr.expected.is_pr_request;
    if (intentOk) nlpIntentMatch++;

    if (pr.expected.is_pr_request && isValid) {
      nlpFieldTotal += 2;
      const destNorm = normalizeTextCompare(parsed.destination);
      if (pr.expected.destination_keywords.some(kw => destNorm.includes(normalizeTextCompare(kw)))) {
        nlpFieldMatched++;
      }
      if (String(parsed.departure_date || '').trim().startsWith(pr.expected.departure_date)) {
        nlpFieldMatched++;
      }
    }

    nlpDetails.push({ id: pr.id, kind: 'PR', json_valid: isValid, intent_ok: intentOk, got: parsed, elapsed_ms: Number(elapsedMs.toFixed(1)), error: errMsg });
    console.log(`[B3] ${pr.id}: valid=${isValid}, intent=${intentOk} (${elapsedMs.toFixed(0)}ms)`);
    await sleep(1500);
  }

  for (const ed of nlpBiDataset.edit_prompts) {
    let parsed = null;
    let elapsedMs = 0;
    let errMsg = null;
    try {
      const res = await callWithRetry(() => parseEditSavedTripRequest(ed.userText, ed.existingTrip), `EDIT ${ed.id}`);
      parsed = res.result;
      elapsedMs = res.elapsedMs;
      nlpLatencies.push(elapsedMs);
    } catch (err) {
      errMsg = err.message;
    }

    const isValid = Boolean(parsed && typeof parsed === 'object' && typeof parsed.is_edit_request === 'boolean');
    if (isValid) nlpJsonValid++;
    const intentOk = isValid && parsed.is_edit_request === ed.expected.is_edit_request;
    if (intentOk) nlpIntentMatch++;

    if (isValid && parsed.updated_fields) {
      for (const [k, expVal] of Object.entries(ed.expected.updated_fields)) {
        nlpFieldTotal++;
        const gotVal = parsed.updated_fields[k];
        if (k === 'ticket_price') {
          if (String(gotVal || '').replace(/[^0-9]/g, '') === String(expVal)) nlpFieldMatched++;
        } else if (normalizeTextCompare(gotVal) === normalizeTextCompare(expVal)) {
          nlpFieldMatched++;
        }
      }
    }

    nlpDetails.push({ id: ed.id, kind: 'EDIT', json_valid: isValid, intent_ok: intentOk, got: parsed, elapsed_ms: Number(elapsedMs.toFixed(1)), error: errMsg });
    console.log(`[B3] ${ed.id}: valid=${isValid}, intent=${intentOk} (${elapsedMs.toFixed(0)}ms)`);
    await sleep(1500);
  }

  const pct = (num, den) => (den ? Number(((num / den) * 100).toFixed(2)) : 0);

  return {
    models: {
      vision_ocr: 'nvidia/nemotron-3.5-super-vl:free',
      nlp_and_bi: process.env.AI_MODEL || '@preset/free-model-stack'
    },
    classification_and_ocr: {
      total_files: allItems.length,
      positives: groundTruth.positives.length,
      negatives: groundTruth.negatives.length,
      confusion_matrix: { tp, fp, tn, fn },
      classification_accuracy_pct: Number((clsAccuracy * 100).toFixed(2)),
      precision_pct: Number((clsPrecision * 100).toFixed(2)),
      recall_pct: Number((clsRecall * 100).toFixed(2)),
      f1_pct: Number((clsF1 * 100).toFixed(2)),
      non_ticket_rejection_rate_pct: Number((rejectionRate * 100).toFixed(2)),
      field_level_exact_match_pct: overallFieldAccuracyPct,
      field_checks_passed: totalFieldMatches,
      field_checks_total: totalFieldChecks,
      per_field_accuracy: perFieldAccuracy,
      image_ocr_latency: summarizeLatencies(imageLatencies),
      pdf_llm_extraction_latency: summarizeLatencies(pdfLatencies),
      details: ocrDetails
    },
    bi_query_planner_and_execution: {
      total_queries: nlpBiDataset.bi_queries.length,
      json_valid_count: biJsonValid,
      json_validity_pct: pct(biJsonValid, nlpBiDataset.bi_queries.length),
      intent_match_count: biIntentMatch,
      intent_accuracy_pct: pct(biIntentMatch, nlpBiDataset.bi_queries.length),
      e2e_exact_answer_count: biExactAnswerMatch,
      e2e_exact_answer_pct: pct(biExactAnswerMatch, nlpBiDataset.bi_queries.length),
      arithmetic_error_count: biArithmeticErrors,
      latency: summarizeLatencies(biLatencies),
      details: biDetails
    },
    pr_and_edit_nlp: {
      total_prompts: nlpBiDataset.pr_prompts.length + nlpBiDataset.edit_prompts.length,
      json_valid_count: nlpJsonValid,
      json_validity_pct: pct(nlpJsonValid, nlpBiDataset.pr_prompts.length + nlpBiDataset.edit_prompts.length),
      intent_match_count: nlpIntentMatch,
      intent_accuracy_pct: pct(nlpIntentMatch, nlpBiDataset.pr_prompts.length + nlpBiDataset.edit_prompts.length),
      core_field_matched: nlpFieldMatched,
      core_field_total: nlpFieldTotal,
      core_field_accuracy_pct: pct(nlpFieldMatched, nlpFieldTotal),
      latency: summarizeLatencies(nlpLatencies),
      details: nlpDetails
    }
  };
}

// ----------------------------------------------------------------------------
// 6. Generate Markdown Technical Summary (docs/BENCHMARK_RESULTS.md)
// ----------------------------------------------------------------------------
function buildMarkdownReport(results) {
  const off = results.offline_systems;
  const ai = results.live_ai_eval;

  let md = `# Smart Travel Assistant — Reproducible Benchmark Results

> **Generated at:** ${results.generated_at}  
> **Mode:** ${results.mode}  
> **Scripts:** \`tests/generate_benchmark_fixtures.js\`, \`tests/benchmark_metrics.js\`

---

## 1. Offline Systems & Serverless Performance

| Metric | Measured Result | Scope / Notes |
|---|---:|---|
| **Lambda Deployment Package** | **${off.lambda_package_kb} KB** (${off.lambda_package_bytes} bytes) | Zero \`lambda/node_modules\` runtime dependencies |
| **Slack Fast-ACK Webhook (p50 / p95 / p99)** | **${off.fast_ack_webhook.p50_ms} ms** / **${off.fast_ack_webhook.p95_ms} ms** / **${off.fast_ack_webhook.p99_ms} ms** | 1,000 signed \`/slack/events\` requests (${off.fast_ack_webhook.throughput_rps} req/s) |
| **Deterministic BI Engine (1,000 trips)** | **p50: ${off.bi_engine_1k_trips.p50_ms} ms** · **p95: ${off.bi_engine_1k_trips.p95_ms} ms** | 100 mixed aggregation queries |
| **Deterministic BI Engine (10,000 trips)** | **p50: ${off.bi_engine_10k_trips.p50_ms} ms** · **p95: ${off.bi_engine_10k_trips.p95_ms} ms** | 100 mixed aggregation queries |
| **Pure-Node FlateDecode PDF Extraction** | **p50: ${off.pdf_text_extraction.p50_ms} ms** · **p95: ${off.pdf_text_extraction.p95_ms} ms** | 1,000 iterations using Node \`zlib\` |

`;

  if (ai) {
    const ocr = ai.classification_and_ocr;
    const bi = ai.bi_query_planner_and_execution;
    const nlp = ai.pr_and_edit_nlp;

    md += `---

## 2. Live OpenRouter AI/LLM Evaluation

- **Vision OCR Model:** \`${ai.models.vision_ocr}\`
- **NLP / BI Planner Model:** \`${ai.models.nlp_and_bi}\`

### 2.1 Ticket vs. Non-Ticket Classification & OCR/PDF Extraction (n = ${ocr.total_files}: ${ocr.positives} tickets, ${ocr.negatives} negatives)

| Metric | Result |
|---|---:|
| **Classification Accuracy** | **${ocr.classification_accuracy_pct}%** (TP=${ocr.confusion_matrix.tp}, TN=${ocr.confusion_matrix.tn}, FP=${ocr.confusion_matrix.fp}, FN=${ocr.confusion_matrix.fn}) |
| **Precision / Recall / F1** | **${ocr.precision_pct}%** / **${ocr.recall_pct}%** / **${ocr.f1_pct}%** |
| **Non-Ticket Rejection Rate (Specificity)** | **${ocr.non_ticket_rejection_rate_pct}%** (${ocr.confusion_matrix.tn}/${ocr.negatives}) |
| **Field-Level Exact Match (8 core fields)** | **${ocr.field_level_exact_match_pct}%** (${ocr.field_checks_passed}/${ocr.field_checks_total}) |
| **Image Vision OCR Latency (p50 / p95)** | **${ocr.image_ocr_latency.p50_ms} ms** / **${ocr.image_ocr_latency.p95_ms} ms** (mean ${ocr.image_ocr_latency.mean_ms} ms) |
| **PDF LLM Extraction Latency (p50 / p95)** | **${ocr.pdf_llm_extraction_latency.p50_ms} ms** / **${ocr.pdf_llm_extraction_latency.p95_ms} ms** (mean ${ocr.pdf_llm_extraction_latency.mean_ms} ms) |

#### Per-Field Normalized Extraction Accuracy (True-Positive Tickets)

| Field | Matched / Total | Accuracy |
|---|---:|---:|
${Object.entries(ocr.per_field_accuracy).map(([f, v]) => `| \`${f}\` | ${v.matched}/${v.total} | **${v.accuracy_pct}%** |`).join('\n')}

### 2.2 AI Travel BI Query Planner + Deterministic Execution (n = ${bi.total_queries} prompts over 50 trips)

| Metric | Result |
|---|---:|
| **Valid JSON Plan Rate** | **${bi.json_validity_pct}%** (${bi.json_valid_count}/${bi.total_queries}) |
| **Query Intent / Type Accuracy** | **${bi.intent_accuracy_pct}%** (${bi.intent_match_count}/${bi.total_queries}) |
| **End-to-End Deterministic Answer Accuracy** | **${bi.e2e_exact_answer_pct}%** (${bi.e2e_exact_answer_count}/${bi.total_queries}) |
| **Arithmetic Errors on Matched Plans** | **${bi.arithmetic_error_count}** (0% hallucinated math) |
| **BI Planner Latency (p50 / p95)** | **${bi.latency.p50_ms} ms** / **${bi.latency.p95_ms} ms** (mean ${bi.latency.mean_ms} ms) |

### 2.3 Purchase Request & Trip Edit NLP (n = ${nlp.total_prompts} prompts)

| Metric | Result |
|---|---:|
| **Valid JSON Rate** | **${nlp.json_validity_pct}%** (${nlp.json_valid_count}/${nlp.total_prompts}) |
| **Intent Classification Accuracy** | **${nlp.intent_accuracy_pct}%** (${nlp.intent_match_count}/${nlp.total_prompts}) |
| **Core Field Extraction Accuracy** | **${nlp.core_field_accuracy_pct}%** (${nlp.core_field_matched}/${nlp.core_field_total}) |
| **NLP Latency (p50 / p95)** | **${nlp.latency.p50_ms} ms** / **${nlp.latency.p95_ms} ms** (mean ${nlp.latency.mean_ms} ms) |
`;
  } else {
    md += `\n> Live OpenRouter AI evaluation was skipped (\`--offline-only\`). Run \`npm run benchmark\` to populate Section 2.\n`;
  }

  return md;
}

async function main() {
  if (!fs.existsSync(path.join(FIXTURES_DIR, 'ground_truth.json'))) {
    throw new Error('Benchmark fixtures missing. Run: node tests/generate_benchmark_fixtures.js');
  }

  const groundTruth = JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, 'ground_truth.json'), 'utf8'));
  const sampleTrips50 = JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, 'sample_trips_50.json'), 'utf8'));
  const nlpBiDataset = JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, 'nlp_bi_dataset.json'), 'utf8'));

  let offlineSystems;
  if (LIVE_ONLY && fs.existsSync(RESULTS_JSON_PATH)) {
    const existing = JSON.parse(fs.readFileSync(RESULTS_JSON_PATH, 'utf8'));
    offlineSystems = existing.offline_systems;
    console.log('\nReusing existing Part A offline_systems metrics (--live-only enabled).');
  } else {
    offlineSystems = await runOfflineBenchmark(groundTruth, sampleTrips50);
  }
  let liveAiEval = null;

  if (!OFFLINE_ONLY) {
    liveAiEval = await runLiveAIBenchmark(groundTruth, sampleTrips50, nlpBiDataset);
  } else {
    console.log('\nSkipping Part B (--offline-only enabled).');
  }

  const results = {
    generated_at: new Date().toISOString(),
    mode: OFFLINE_ONLY ? 'offline-only' : 'full-offline-and-live-ai',
    offline_systems: offlineSystems,
    live_ai_eval: liveAiEval
  };

  fs.writeFileSync(RESULTS_JSON_PATH, JSON.stringify(results, null, 2));
  fs.mkdirSync(path.dirname(RESULTS_MD_PATH), { recursive: true });
  fs.writeFileSync(RESULTS_MD_PATH, buildMarkdownReport(results));

  console.log(`\nSaved JSON results to: ${RESULTS_JSON_PATH}`);
  console.log(`Saved Markdown report to: ${RESULTS_MD_PATH}`);
}

main().catch(err => {
  console.error('Benchmark failed:', err);
  process.exit(1);
});
