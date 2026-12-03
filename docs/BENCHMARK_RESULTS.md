# Smart Travel Assistant — Reproducible Benchmark Results

> **Generated at:** 2026-12-03T16:50:53.767Z  
> **Mode:** full-offline-and-live-ai  
> **Scripts:** `tests/generate_benchmark_fixtures.js`, `tests/benchmark_metrics.js`

---

## 1. Offline Systems & Serverless Performance

| Metric | Measured Result | Scope / Notes |
|---|---:|---|
| **Lambda Deployment Package** | **41 KB** (41979 bytes) | Zero `lambda/node_modules` runtime dependencies |
| **Slack Fast-ACK Webhook (p50 / p95 / p99)** | **0.01 ms** / **0.01 ms** / **0.03 ms** | 1,000 signed `/slack/events` requests (65005.6 req/s) |
| **Deterministic BI Engine (1,000 trips)** | **p50: 1 ms** · **p95: 908.65 ms** | 100 mixed aggregation queries |
| **Deterministic BI Engine (10,000 trips)** | **p50: 9.79 ms** · **p95: 8985.15 ms** | 100 mixed aggregation queries |
| **Pure-Node FlateDecode PDF Extraction** | **p50: 0.04 ms** · **p95: 0.12 ms** | 1,000 iterations using Node `zlib` |

---

## 2. Live OpenRouter AI/LLM Evaluation

- **Vision OCR Model:** `nvidia/nemotron-3.5-super-vl:free`
- **NLP / BI Planner Model:** `@preset/free-model-stack`

### 2.1 Ticket vs. Non-Ticket Classification & OCR/PDF Extraction (n = 20: 12 tickets, 8 negatives)

| Metric | Result |
|---|---:|
| **Classification Accuracy** | **95%** (TP=11, TN=8, FP=0, FN=1) |
| **Precision / Recall / F1** | **100%** / **91.67%** / **95.65%** |
| **Non-Ticket Rejection Rate (Specificity)** | **100%** (8/8) |
| **Field-Level Exact Match (8 core fields)** | **100%** (88/88) |
| **Image Vision OCR Latency (p50 / p95)** | **2215.66 ms** / **17663.25 ms** (mean 3407.28 ms) |
| **PDF LLM Extraction Latency (p50 / p95)** | **10515.1 ms** / **14356.19 ms** (mean 9035.19 ms) |

#### Per-Field Normalized Extraction Accuracy (True-Positive Tickets)

| Field | Matched / Total | Accuracy |
|---|---:|---:|
| `passenger_name` | 11/11 | **100%** |
| `flight_number` | 11/11 | **100%** |
| `departure_iata` | 11/11 | **100%** |
| `arrival_iata` | 11/11 | **100%** |
| `departure_time` | 11/11 | **100%** |
| `pnr` | 11/11 | **100%** |
| `ticket_class` | 11/11 | **100%** |
| `ticket_price` | 11/11 | **100%** |

### 2.2 AI Travel BI Query Planner + Deterministic Execution (n = 20 prompts over 50 trips)

| Metric | Result |
|---|---:|
| **Valid JSON Plan Rate** | **100%** (20/20) |
| **Query Intent / Type Accuracy** | **85%** (17/20) |
| **End-to-End Deterministic Answer Accuracy** | **100%** (20/20) |
| **Arithmetic Errors on Matched Plans** | **0** (0% hallucinated math) |
| **BI Planner Latency (p50 / p95)** | **9351.01 ms** / **25339.37 ms** (mean 12535.43 ms) |

### 2.3 Purchase Request & Trip Edit NLP (n = 10 prompts)

| Metric | Result |
|---|---:|
| **Valid JSON Rate** | **80%** (8/10) |
| **Intent Classification Accuracy** | **80%** (8/10) |
| **Core Field Extraction Accuracy** | **100%** (12/12) |
| **NLP Latency (p50 / p95)** | **6439.76 ms** / **16227.75 ms** (mean 7737.52 ms) |
