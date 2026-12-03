/**
 * Benchmark Fixture Generator for Smart Travel Assistant
 * Generates:
 *  - 12 positive flight tickets (8 rendered PNGs + 4 FlateDecode PDFs)
 *  - 8 non-ticket negatives (4 rendered PNGs + 2 real wallpaper PNGs + 2 FlateDecode PDFs)
 *  - 50 synthetic TravelBookings trips (sample_trips_50.json)
 *  - 30 labeled NLP & BI prompts (nlp_bi_dataset.json)
 *  - ground_truth.json manifest for Vision OCR & Classification
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { execFileSync } = require('child_process');
const { executeBIQuery } = require('../lambda/bi_analytics_service');

const FIXTURES_DIR = path.join(__dirname, 'benchmark_fixtures');
const WALLPAPER_DIR = path.join(__dirname, '..', '.agents', 'skills', 'film-demo', 'assets', 'wallpapers');
const BENCHMARK_NOW_ISO = '2026-12-03T10:00:00+07:00';

fs.mkdirSync(FIXTURES_DIR, { recursive: true });

function buildFlatePdf(lines) {
  const ops = ['BT', '/F1 11 Tf', '50 760 Td', '16 TL'];
  for (let i = 0; i < lines.length; i++) {
    const safe = String(lines[i]).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
    if (i === 0) ops.push(`(${safe}) Tj`);
    else ops.push(`T* (${safe}) Tj`);
  }
  ops.push('ET');
  const streamText = ops.join('\n');
  const compressed = zlib.deflateSync(Buffer.from(streamText, 'latin1'));

  const objects = [];
  objects.push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  objects.push('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n');
  objects.push('3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n');
  objects.push('4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n');

  const obj5Head = `5 0 obj\n<< /Length ${compressed.length} /Filter /FlateDecode >>\nstream\n`;
  const obj5Tail = '\nendstream\nendobj\n';

  const chunks = [Buffer.from('%PDF-1.4\n', 'latin1')];
  const offsets = [0];
  let pos = chunks[0].length;

  for (const objStr of objects) {
    offsets.push(pos);
    const b = Buffer.from(objStr, 'latin1');
    chunks.push(b);
    pos += b.length;
  }

  offsets.push(pos);
  const b5Head = Buffer.from(obj5Head, 'latin1');
  const b5Tail = Buffer.from(obj5Tail, 'latin1');
  chunks.push(b5Head, compressed, b5Tail);
  pos += b5Head.length + compressed.length + b5Tail.length;

  const xrefPos = pos;
  let xref = `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    xref += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
  }
  const trailer = `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  chunks.push(Buffer.from(xref + trailer, 'latin1'));

  return Buffer.concat(chunks);
}

function renderBoardingPassHtml(spec) {
  const fareBlock = spec.ticket_price === 'Chưa rõ'
    ? `<div class="fare-box muted">BOARDING PASS — FARE NOT PRINTED</div>`
    : `<div class="fare-box">TOTAL FARE: <strong>${Number(spec.ticket_price).toLocaleString('en-US')} VND</strong></div>`;

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; font-family: 'Segoe UI', Arial, sans-serif; }
  body { background: #eef2f7; padding: 28px; width: 920px; }
  .card { background: #ffffff; border-radius: 14px; overflow: hidden; box-shadow: 0 8px 24px rgba(15,23,42,0.12); border: 1px solid #cbd5e1; }
  .header { background: ${spec.brandColor}; color: #ffffff; padding: 18px 28px; display: flex; justify-content: space-between; align-items: center; }
  .airline { font-size: 22px; font-weight: 700; letter-spacing: 0.5px; }
  .doc-type { font-size: 13px; text-transform: uppercase; letter-spacing: 1.5px; opacity: 0.92; }
  .body { padding: 24px 28px; display: grid; grid-template-columns: 2.1fr 1fr; gap: 24px; }
  .route-row { display: flex; align-items: center; justify-content: space-between; padding-bottom: 18px; border-bottom: 2px dashed #e2e8f0; margin-bottom: 18px; }
  .airport { text-align: left; }
  .airport.right { text-align: right; }
  .iata { font-size: 38px; font-weight: 800; color: #0f172a; line-height: 1; }
  .city { font-size: 13px; color: #475569; margin-top: 4px; font-weight: 600; }
  .plane-line { flex: 1; text-align: center; padding: 0 18px; color: #64748b; font-size: 13px; font-weight: 600; }
  .flight-pill { display: inline-block; background: #f1f5f9; border: 1px solid #cbd5e1; padding: 4px 12px; border-radius: 999px; color: #0f172a; font-weight: 700; margin-bottom: 4px; }
  .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; }
  .field-label { font-size: 11px; text-transform: uppercase; color: #64748b; letter-spacing: 0.6px; }
  .field-val { font-size: 15px; font-weight: 700; color: #0f172a; margin-top: 3px; }
  .stub { border-left: 2px dashed #cbd5e1; padding-left: 22px; display: flex; flex-direction: column; justify-content: space-between; }
  .fare-box { background: #ecfdf5; border: 1px solid #6ee7b7; color: #065f46; padding: 10px 12px; border-radius: 8px; font-size: 13px; margin-top: 12px; }
  .fare-box.muted { background: #f8fafc; border-color: #cbd5e1; color: #475569; }
  .barcode { height: 48px; background: repeating-linear-gradient(90deg, #0f172a 0px, #0f172a 3px, #fff 3px, #fff 6px, #0f172a 6px, #0f172a 7px, #fff 7px, #fff 11px); margin-top: 14px; opacity: 0.85; }
</style>
</head>
<body>
  <div class="card">
    <div class="header">
      <div>
        <div class="airline">${spec.airline}</div>
        <div class="doc-type">Electronic Ticket / Boarding Pass</div>
      </div>
      <div style="text-align:right">
        <div class="doc-type">BOOKING REF (PNR)</div>
        <div style="font-size:20px;font-weight:800;letter-spacing:1.5px;">${spec.pnr}</div>
      </div>
    </div>
    <div class="body">
      <div>
        <div class="route-row">
          <div class="airport">
            <div class="iata">${spec.departure_iata}</div>
            <div class="city">${spec.departure_city_display}</div>
          </div>
          <div class="plane-line">
            <div class="flight-pill">${spec.flight_number}</div>
            <div>DIRECT FLIGHT</div>
          </div>
          <div class="airport right">
            <div class="iata">${spec.arrival_iata}</div>
            <div class="city">${spec.arrival_city_display}</div>
          </div>
        </div>
        <div class="grid">
          <div><div class="field-label">Passenger Name</div><div class="field-val">${spec.raw_passenger_name}</div></div>
          <div><div class="field-label">Departure</div><div class="field-val">${spec.departure_time}</div></div>
          <div><div class="field-label">Arrival</div><div class="field-val">${spec.arrival_time}</div></div>
          <div><div class="field-label">Class</div><div class="field-val">${spec.ticket_class}</div></div>
          <div><div class="field-label">Seat / Gate</div><div class="field-val">${spec.seat} / G12</div></div>
          <div><div class="field-label">Status</div><div class="field-val">CONFIRMED</div></div>
        </div>
      </div>
      <div class="stub">
        <div>
          <div class="field-label">Passenger</div>
          <div class="field-val">${spec.raw_passenger_name}</div>
          <div class="field-label" style="margin-top:10px;">Flight & Route</div>
          <div class="field-val">${spec.flight_number}: ${spec.departure_iata} -> ${spec.arrival_iata}</div>
          <div class="field-label" style="margin-top:10px;">PNR</div>
          <div class="field-val">${spec.pnr}</div>
          ${fareBlock}
        </div>
        <div class="barcode"></div>
      </div>
    </div>
  </div>
</body>
</html>`;
}

function renderNonTicketHtml(spec) {
  return `<!DOCTYPE html>
<html>
<head><meta charset="utf-8" />
<style>
  body { background: #f3f4f6; padding: 32px; font-family: 'Segoe UI', Arial, sans-serif; width: 760px; }
  .doc { background: #fff; border: 1px solid #d1d5db; border-radius: 10px; padding: 28px; }
  h1 { font-size: 20px; color: #111827; margin-bottom: 6px; }
  .sub { font-size: 13px; color: #6b7280; margin-bottom: 18px; }
  table { width: 100%; border-collapse: collapse; margin: 14px 0; }
  th, td { border-bottom: 1px solid #e5e7eb; padding: 8px 6px; text-align: left; font-size: 14px; }
  .total { font-size: 16px; font-weight: 700; text-align: right; margin-top: 14px; color: #111827; }
</style>
</head>
<body>
  <div class="doc">
    <h1>${spec.title}</h1>
    <div class="sub">${spec.subtitle}</div>
    ${spec.bodyHtml}
  </div>
</body>
</html>`;
}

async function renderPngFixtures(htmlTasks) {
  let playwright;
  let browser;
  try {
    playwright = require('../demos/node_modules/playwright');
    browser = await playwright.chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 960, height: 520 } });
    for (const task of htmlTasks) {
      await page.setContent(task.html, { waitUntil: 'load' });
      const locator = page.locator('body > *').first();
      await locator.screenshot({ path: task.outPath });
    }
    await browser.close();
    return 'playwright-chromium';
  } catch (err) {
    if (browser) await browser.close().catch(() => {});
    console.warn('Playwright rendering failed, falling back to .NET System.Drawing:', err.message);
    for (const task of htmlTasks) {
      const psScript = `
Add-Type -AssemblyName System.Drawing
$bmp = New-Object System.Drawing.Bitmap 900, 420
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.Clear([System.Drawing.Color]::White)
$fontTitle = New-Object System.Drawing.Font("Arial", 16, [System.Drawing.FontStyle]::Bold)
$fontBody = New-Object System.Drawing.Font("Arial", 12)
$brush = [System.Drawing.Brushes]::Black
$lines = @(${task.fallbackLines.map(l => `'${l.replace(/'/g, "''")}'`).join(',')})
$y = 24
foreach ($line in $lines) {
  $f = if ($y -eq 24) { $fontTitle } else { $fontBody }
  $g.DrawString($line, $f, $brush, 28, $y)
  $y += 32
}
$bmp.Save('${task.outPath.replace(/'/g, "''")}', [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose()
$bmp.Dispose()
`;
      execFileSync('powershell.exe', ['-NoProfile', '-Command', psScript], { stdio: 'pipe' });
    }
    return 'system-drawing-fallback';
  }
}

function buildPositiveTickets() {
  return [
    {
      id: 'ticket_01',
      file: 'ticket_01_vn_domestic.png',
      type: 'image',
      mimeType: 'image/png',
      brandColor: '#005689',
      raw_passenger_name: 'NGUYEN / MINH ANH',
      passenger_name: 'Nguyen Minh Anh',
      airline: 'Vietnam Airlines',
      flight_number: 'VN214',
      departure_city_display: 'Ho Chi Minh City',
      departure_iata: 'SGN',
      departure_city: 'Hồ Chí Minh',
      arrival_city_display: 'Ha Noi',
      arrival_iata: 'HAN',
      arrival_city: 'Hà Nội',
      departure_time: '2026-12-10 08:30',
      arrival_time: '2026-12-10 10:40',
      pnr: 'VN8K2P',
      seat: '14A',
      ticket_class: 'Economy',
      ticket_price: '1850000'
    },
    {
      id: 'ticket_02',
      file: 'ticket_02_vj_dad.png',
      type: 'image',
      mimeType: 'image/png',
      brandColor: '#c8102e',
      raw_passenger_name: 'TRAN THI THU HA',
      passenger_name: 'Tran Thi Thu Ha',
      airline: 'Vietjet Air',
      flight_number: 'VJ132',
      departure_city_display: 'Ho Chi Minh City',
      departure_iata: 'SGN',
      departure_city: 'Hồ Chí Minh',
      arrival_city_display: 'Da Nang',
      arrival_iata: 'DAD',
      arrival_city: 'Đà Nẵng',
      departure_time: '2026-12-12 14:15',
      arrival_time: '2026-12-12 15:35',
      pnr: 'VJ9M4T',
      seat: '21C',
      ticket_class: 'Economy',
      ticket_price: '1290000'
    },
    {
      id: 'ticket_03',
      file: 'ticket_03_qh_pqc_business.png',
      type: 'image',
      mimeType: 'image/png',
      brandColor: '#0f766e',
      raw_passenger_name: 'LE / QUOC BAO',
      passenger_name: 'Le Quoc Bao',
      airline: 'Bamboo Airways',
      flight_number: 'QH204',
      departure_city_display: 'Ha Noi',
      departure_iata: 'HAN',
      departure_city: 'Hà Nội',
      arrival_city_display: 'Phu Quoc',
      arrival_iata: 'PQC',
      arrival_city: 'Phú Quốc',
      departure_time: '2026-12-14 09:00',
      arrival_time: '2026-12-14 11:10',
      pnr: 'QH7B5N',
      seat: '02A',
      ticket_class: 'Business',
      ticket_price: '4200000'
    },
    {
      id: 'ticket_04',
      file: 'ticket_04_ak_kul_noprice.png',
      type: 'image',
      mimeType: 'image/png',
      brandColor: '#b91c1c',
      raw_passenger_name: 'PHAM / HOANG NAM',
      passenger_name: 'Pham Hoang Nam',
      airline: 'Airasia',
      flight_number: 'AK521',
      departure_city_display: 'Ho Chi Minh City',
      departure_iata: 'SGN',
      departure_city: 'Hồ Chí Minh',
      arrival_city_display: 'Kuala Lumpur',
      arrival_iata: 'KUL',
      arrival_city: 'Kuala Lumpur',
      departure_time: '2026-12-16 11:25',
      arrival_time: '2026-12-16 14:20',
      pnr: 'AK3X9Q',
      seat: '18F',
      ticket_class: 'Economy',
      ticket_price: 'Chưa rõ'
    },
    {
      id: 'ticket_05',
      file: 'ticket_05_sq_sin_business.png',
      type: 'image',
      mimeType: 'image/png',
      brandColor: '#1e3a8a',
      raw_passenger_name: 'VO / THANH TUNG',
      passenger_name: 'Vo Thanh Tung',
      airline: 'Singapore Airlines',
      flight_number: 'SQ177',
      departure_city_display: 'Ho Chi Minh City',
      departure_iata: 'SGN',
      departure_city: 'Hồ Chí Minh',
      arrival_city_display: 'Singapore',
      arrival_iata: 'SIN',
      arrival_city: 'Singapore',
      departure_time: '2026-12-18 12:15',
      arrival_time: '2026-12-18 15:20',
      pnr: 'SQ6L8W',
      seat: '11K',
      ticket_class: 'Business',
      ticket_price: '9650000'
    },
    {
      id: 'ticket_06',
      file: 'ticket_06_nh_nrt.png',
      type: 'image',
      mimeType: 'image/png',
      brandColor: '#1d4ed8',
      raw_passenger_name: 'DOAN / NGOC MAI',
      passenger_name: 'Doan Ngoc Mai',
      airline: 'All Nippon Airways',
      flight_number: 'NH834',
      departure_city_display: 'Ho Chi Minh City',
      departure_iata: 'SGN',
      departure_city: 'Hồ Chí Minh',
      arrival_city_display: 'Tokyo Narita',
      arrival_iata: 'NRT',
      arrival_city: 'Tokyo',
      departure_time: '2026-12-20 07:05',
      arrival_time: '2026-12-20 15:00',
      pnr: 'NH4R7Y',
      seat: '24D',
      ticket_class: 'Economy',
      ticket_price: '12400000'
    },
    {
      id: 'ticket_07',
      file: 'ticket_07_ke_icn_noprice.png',
      type: 'image',
      mimeType: 'image/png',
      brandColor: '#0284c7',
      raw_passenger_name: 'HOANG / DUC THINH',
      passenger_name: 'Hoang Duc Thinh',
      airline: 'Korean Air',
      flight_number: 'KE476',
      departure_city_display: 'Ha Noi',
      departure_iata: 'HAN',
      departure_city: 'Hà Nội',
      arrival_city_display: 'Seoul Incheon',
      arrival_iata: 'ICN',
      arrival_city: 'Seoul',
      departure_time: '2026-12-21 23:30',
      arrival_time: '2026-12-22 05:50',
      pnr: 'KE5V2M',
      seat: '30B',
      ticket_class: 'Economy',
      ticket_price: 'Chưa rõ'
    },
    {
      id: 'ticket_08',
      file: 'ticket_08_vn_pqc.png',
      type: 'image',
      mimeType: 'image/png',
      brandColor: '#005689',
      raw_passenger_name: 'BUI / KHANH LINH',
      passenger_name: 'Bui Khanh Linh',
      airline: 'Vietnam Airlines',
      flight_number: 'VN1825',
      departure_city_display: 'Ho Chi Minh City',
      departure_iata: 'SGN',
      departure_city: 'Hồ Chí Minh',
      arrival_city_display: 'Phu Quoc',
      arrival_iata: 'PQC',
      arrival_city: 'Phú Quốc',
      departure_time: '2026-12-23 16:40',
      arrival_time: '2026-12-23 17:45',
      pnr: 'VN2Z8C',
      seat: '09F',
      ticket_class: 'Economy',
      ticket_price: '1620000'
    },
    {
      id: 'ticket_09',
      file: 'ticket_09_pdf_vn_han.pdf',
      type: 'pdf',
      mimeType: 'application/pdf',
      raw_passenger_name: 'DANG / VAN HUNG',
      passenger_name: 'Dang Van Hung',
      airline: 'Vietnam Airlines',
      flight_number: 'VN240',
      departure_iata: 'SGN',
      departure_city: 'Hồ Chí Minh',
      arrival_iata: 'HAN',
      arrival_city: 'Hà Nội',
      departure_time: '2026-12-11 10:00',
      arrival_time: '2026-12-11 12:15',
      pnr: 'VN4D9K',
      ticket_class: 'Economy',
      ticket_price: '2150000'
    },
    {
      id: 'ticket_10',
      file: 'ticket_10_pdf_sq_sin.pdf',
      type: 'pdf',
      mimeType: 'application/pdf',
      raw_passenger_name: 'TRINH / MY LINH',
      passenger_name: 'Trinh My Linh',
      airline: 'Singapore Airlines',
      flight_number: 'SQ185',
      departure_iata: 'SGN',
      departure_city: 'Hồ Chí Minh',
      arrival_iata: 'SIN',
      arrival_city: 'Singapore',
      departure_time: '2026-12-15 15:55',
      arrival_time: '2026-12-15 19:00',
      pnr: 'SQ9P3J',
      ticket_class: 'Business',
      ticket_price: '10800000'
    },
    {
      id: 'ticket_11',
      file: 'ticket_11_pdf_vj_dad_noprice.pdf',
      type: 'pdf',
      mimeType: 'application/pdf',
      raw_passenger_name: 'NGO / GIA HUY',
      passenger_name: 'Ngo Gia Huy',
      airline: 'Vietjet Air',
      flight_number: 'VJ638',
      departure_iata: 'SGN',
      departure_city: 'Hồ Chí Minh',
      arrival_iata: 'DAD',
      arrival_city: 'Đà Nẵng',
      departure_time: '2026-12-17 18:20',
      arrival_time: '2026-12-17 19:40',
      pnr: 'VJ7C1R',
      ticket_class: 'Economy',
      ticket_price: 'Chưa rõ'
    },
    {
      id: 'ticket_12',
      file: 'ticket_12_pdf_nh_nrt.pdf',
      type: 'pdf',
      mimeType: 'application/pdf',
      raw_passenger_name: 'LY / THANH SON',
      passenger_name: 'Ly Thanh Son',
      airline: 'All Nippon Airways',
      flight_number: 'NH892',
      departure_iata: 'HAN',
      departure_city: 'Hà Nội',
      arrival_iata: 'NRT',
      arrival_city: 'Tokyo',
      departure_time: '2026-12-19 00:35',
      arrival_time: '2026-12-19 07:10',
      pnr: 'NH2W6E',
      ticket_class: 'Economy',
      ticket_price: '13500000'
    }
  ];
}

function buildNegativeFixtures() {
  return [
    {
      id: 'neg_01',
      file: 'neg_01_receipt.png',
      type: 'image',
      mimeType: 'image/png',
      category: 'restaurant_receipt',
      title: 'HOA SEN RESTAURANT - VAT RECEIPT',
      subtitle: '123 Le Loi, District 1, Ho Chi Minh City | Invoice #INV-20261201',
      bodyHtml: `<table>
        <tr><th>Item</th><th>Qty</th><th>Amount</th></tr>
        <tr><td>Business Lunch Set</td><td>4</td><td>1,200,000 VND</td></tr>
        <tr><td>Mineral Water & Tea</td><td>4</td><td>160,000 VND</td></tr>
        <tr><td>VAT (8%)</td><td>-</td><td>108,800 VND</td></tr>
      </table><div class="total">TOTAL PAID: 1,468,800 VND</div>`,
      fallbackLines: ['HOA SEN RESTAURANT - VAT RECEIPT', 'Invoice #INV-20261201', 'Business Lunch Set x4: 1,200,000 VND', 'TOTAL PAID: 1,468,800 VND']
    },
    {
      id: 'neg_02',
      file: 'neg_02_hotel.png',
      type: 'image',
      mimeType: 'image/png',
      category: 'hotel_invoice',
      title: 'LOTUS GRAND HOTEL - ACCOMMODATION FOLIO',
      subtitle: 'Check-in: 2026-12-10 | Check-out: 2026-12-12 | Guest: NGUYEN MINH ANH',
      bodyHtml: `<table>
        <tr><th>Description</th><th>Nights</th><th>Rate</th></tr>
        <tr><td>Deluxe King Room (Room 804)</td><td>2</td><td>1,600,000 VND/night</td></tr>
        <tr><td>Breakfast Buffet Included</td><td>2</td><td>0 VND</td></tr>
      </table><div class="total">HOTEL TOTAL: 3,200,000 VND</div>`,
      fallbackLines: ['LOTUS GRAND HOTEL - ACCOMMODATION FOLIO', 'Check-in: 2026-12-10 | Check-out: 2026-12-12', 'Deluxe King Room 2 nights: 3,200,000 VND']
    },
    {
      id: 'neg_03',
      file: 'neg_03_bus_ticket.png',
      type: 'image',
      mimeType: 'image/png',
      category: 'sleeper_bus_ticket',
      title: 'PHUONG TRANG FUTA BUS LINES - VE XE KHACH',
      subtitle: 'Tuyen: Ben xe Mien Tay (TP.HCM) -> Ben xe Da Lat | So ghe: B12 (Tang tren)',
      bodyHtml: `<table>
        <tr><th>Thong tin chuyen xe</th><th>Chi tiet</th></tr>
        <tr><td>Bien so xe</td><td>51B-298.45 (Xe giuong nam 34 cho)</td></tr>
        <tr><td>Gio khoi hanh</td><td>2026-12-15 22:00</td></tr>
        <tr><td>Hanh khach</td><td>TRAN VAN NAM</td></tr>
      </table><div class="total">GIA VE XE: 290,000 VND</div>`,
      fallbackLines: ['PHUONG TRANG FUTA BUS LINES - VE XE KHACH', 'Tuyen: TP.HCM -> Da Lat | Bien so: 51B-298.45', 'Gio khoi hanh: 2026-12-15 22:00 | GIA VE XE: 290,000 VND']
    },
    {
      id: 'neg_04',
      file: 'neg_04_chat.png',
      type: 'image',
      mimeType: 'image/png',
      category: 'chat_screenshot',
      title: '#general - Team Standup Notes (2026-12-03)',
      subtitle: 'Internal engineering discussion screenshot',
      bodyHtml: `<div style="line-height:1.8;font-size:14px;color:#334155;">
        <p><strong>@minh.anh:</strong> Morning team, sprint 4 review starts at 10:30 AM today.</p>
        <p><strong>@quoc.bao:</strong> Deployed Terraform state update to staging, zero errors.</p>
        <p><strong>@thu.ha:</strong> Please submit Q4 expense receipts before Friday 17:00.</p>
      </div>`,
      fallbackLines: ['#general - Team Standup Notes', '@minh.anh: Sprint 4 review starts at 10:30 AM today.', '@quoc.bao: Deployed Terraform state update to staging.']
    },
    {
      id: 'neg_05',
      file: 'neg_05_landscape.png',
      type: 'image',
      mimeType: 'image/png',
      category: 'landscape_photo',
      copyFrom: path.join(WALLPAPER_DIR, 'photo-beach-tropical.png')
    },
    {
      id: 'neg_06',
      file: 'neg_06_architecture.png',
      type: 'image',
      mimeType: 'image/png',
      category: 'building_photo',
      copyFrom: path.join(WALLPAPER_DIR, 'photo-architecture-white.png')
    },
    {
      id: 'neg_07',
      file: 'neg_07_restaurant_pdf.pdf',
      type: 'pdf',
      mimeType: 'application/pdf',
      category: 'restaurant_receipt_pdf',
      pdfLines: [
        'SAIGON BISTRO - TAX INVOICE',
        'Invoice No: INV-2026-8812 | Date: 2026-12-01',
        'Customer: Cong ty TNHH ABC',
        'Item 1: Client Dinner Set x 3 = 1,800,000 VND',
        'Item 2: Beverages = 320,000 VND',
        'VAT 8%: 169,600 VND',
        'Total Payment: 2,289,600 VND (Paid by Corporate Card)'
      ]
    },
    {
      id: 'neg_08',
      file: 'neg_08_contract_pdf.pdf',
      type: 'pdf',
      mimeType: 'application/pdf',
      category: 'service_contract_pdf',
      pdfLines: [
        'SERVICE LEVEL AGREEMENT AND OFFICE LEASE CONTRACT',
        'Contract ID: SLA-2026-009 | Effective Date: 2026-11-01',
        'Party A: Landmark Office Tower Management Co.',
        'Party B: TechViet Enterprise Solutions JSC',
        'Scope: Monthly coworking office rental and high-speed internet maintenance.',
        'Monthly Service Fee: 25,000,000 VND per month excluding VAT.'
      ]
    }
  ];
}

function buildSampleTrips50() {
  const departments = ['Kỹ Thuật', 'Nhân Sự / Quản Lý', 'Kinh Doanh', 'Tài Chính'];
  const routes = [
    { depIata: 'SGN', depCity: 'Hồ Chí Minh', arrIata: 'HAN', arrCity: 'Hà Nội', airline: 'Vietnam Airlines', prefix: 'VN', price: '1850000', cls: 'Economy' },
    { depIata: 'SGN', depCity: 'Hồ Chí Minh', arrIata: 'DAD', arrCity: 'Đà Nẵng', airline: 'Vietjet Air', prefix: 'VJ', price: '1250000', cls: 'Economy' },
    { depIata: 'HAN', depCity: 'Hà Nội', arrIata: 'PQC', arrCity: 'Phú Quốc', airline: 'Bamboo Airways', prefix: 'QH', price: '2900000', cls: 'Economy' },
    { depIata: 'SGN', depCity: 'Hồ Chí Minh', arrIata: 'SIN', arrCity: 'Singapore', airline: 'Singapore Airlines', prefix: 'SQ', price: '8500000', cls: 'Business' },
    { depIata: 'SGN', depCity: 'Hồ Chí Minh', arrIata: 'KUL', arrCity: 'Kuala Lumpur', airline: 'AirAsia', prefix: 'AK', price: '3100000', cls: 'Economy' },
    { depIata: 'HAN', depCity: 'Hà Nội', arrIata: 'NRT', arrCity: 'Tokyo', airline: 'All Nippon Airways', prefix: 'NH', price: '12800000', cls: 'Economy' },
    { depIata: 'SGN', depCity: 'Hồ Chí Minh', arrIata: 'HAN', arrCity: 'Hà Nội', airline: 'Vietnam Airlines', prefix: 'VN', price: 'Chưa rõ', cls: 'Economy' },
    { depIata: 'SGN', depCity: 'Hồ Chí Minh', arrIata: 'DAD', arrCity: 'Đà Nẵng', airline: 'Bamboo Airways', prefix: 'QH', price: '3400000', cls: 'Business' }
  ];

  const trips = [];
  for (let i = 1; i <= 50; i++) {
    const r = routes[(i - 1) % routes.length];
    const dept = departments[(i - 1) % departments.length];
    const isNov = i <= 20;
    const monthStr = isNov ? '2026-11' : '2026-12';
    // Make trips 21..26 depart within [2026-12-04 .. 2026-12-09] (within 7 days of BENCHMARK_NOW_ISO = 2026-12-03)
    let dayNum;
    if (isNov) {
      dayNum = ((i - 1) % 25) + 1;
    } else if (i <= 26) {
      dayNum = 4 + (i - 21); // Dec 4..9
    } else {
      dayNum = 12 + ((i - 27) % 18); // Dec 12..29
    }
    const dayStr = String(dayNum).padStart(2, '0');
    const hourStr = String(7 + (i % 12)).padStart(2, '0');
    const tripId = `TRIP-${monthStr.replace('-', '')}-${String(i).padStart(3, '0')}`;

    trips.push({
      trip_id: tripId,
      status: 'APPROVED',
      passenger_name: `Nhan Vien ${String(i).padStart(2, '0')}`,
      slack_username: `@nv${String(i).padStart(2, '0')}`,
      department: dept,
      airline: r.airline,
      flight_number: `${r.prefix}${100 + i}`,
      departure_city: r.depCity,
      departure_iata: r.depIata,
      arrival_city: r.arrCity,
      arrival_iata: r.arrIata,
      departure_time: `${monthStr}-${dayStr} ${hourStr}:30`,
      ticket_class: r.cls,
      ticket_price: r.price,
      created_at: `${monthStr}-01T08:00:00Z`
    });
  }

  // Add 2 non-confirmed records (DRAFT# and CANCELLED) to verify filterConfirmedTrips isolation
  trips.push({
    trip_id: 'DRAFT#C0CH1CC22FL#1700000',
    status: 'DRAFT',
    passenger_name: 'Draft User',
    department: 'Kỹ Thuật',
    airline: 'Vietnam Airlines',
    arrival_city: 'Hà Nội',
    arrival_iata: 'HAN',
    departure_time: '2026-12-05 08:00',
    ticket_price: '99999999'
  });
  trips.push({
    trip_id: 'TRIP-202612-999',
    status: 'CANCELLED',
    passenger_name: 'Cancelled User',
    department: 'Kinh Doanh',
    airline: 'Vietjet Air',
    arrival_city: 'Đà Nẵng',
    arrival_iata: 'DAD',
    departure_time: '2026-12-05 09:00',
    ticket_price: '50000000'
  });

  return trips;
}

function buildNlpBiDataset(sampleTrips50) {
  const nowDate = new Date(BENCHMARK_NOW_ISO);

  const biPromptsRaw = [
    { id: 'BI-01', lang: 'vi', question: 'Tổng chi phí công tác tháng 12/2026 là bao nhiêu?', plan: { is_bi_query: true, query_type: 'COST_SUMMARY', group_by: null, filters: { month: '2026-12' } } },
    { id: 'BI-02', lang: 'vi', question: 'Thống kê chi phí công tác tháng 11/2026.', plan: { is_bi_query: true, query_type: 'COST_SUMMARY', group_by: null, filters: { month: '2026-11' } } },
    { id: 'BI-03', lang: 'vi', question: 'Phân bổ chi phí và số chuyến bay theo từng phòng ban.', plan: { is_bi_query: true, query_type: 'GROUP_BY_DEPARTMENT', group_by: 'department', filters: {} } },
    { id: 'BI-04', lang: 'vi', question: 'Thống kê số lượng chuyến bay và tổng tiền theo từng hãng hàng không.', plan: { is_bi_query: true, query_type: 'GROUP_BY_AIRLINE', group_by: 'airline', filters: {} } },
    { id: 'BI-05', lang: 'vi', question: 'Thống kê các chuyến công tác theo điểm đến.', plan: { is_bi_query: true, query_type: 'GROUP_BY_DESTINATION', group_by: 'arrival_city', filters: {} } },
    { id: 'BI-06', lang: 'vi', question: 'Liệt kê các vé máy bay chưa rõ giá để kế toán đối soát.', plan: { is_bi_query: true, query_type: 'MISSING_PRICE_AUDIT', group_by: null, filters: { missing_price_only: true } } },
    { id: 'BI-07', lang: 'vi', question: 'Các chuyến bay sắp khởi hành trong 7 ngày tới là những chuyến nào?', plan: { is_bi_query: true, query_type: 'UPCOMING_FLIGHTS', group_by: null, filters: { upcoming_days: 7 } } },
    { id: 'BI-08', lang: 'vi', question: 'Tổng chi phí công tác của phòng Kỹ Thuật là bao nhiêu?', plan: { is_bi_query: true, query_type: 'COST_SUMMARY', group_by: null, filters: { department: 'Kỹ Thuật' } } },
    { id: 'BI-09', lang: 'vi', question: 'Thống kê các chuyến bay đi Hà Nội (HAN).', plan: { is_bi_query: true, query_type: 'LIST_TRIPS', group_by: null, filters: { destination: 'HAN' } } },
    { id: 'BI-10', lang: 'vi', question: 'Có bao nhiêu chuyến bay của hãng Vietnam Airlines?', plan: { is_bi_query: true, query_type: 'LIST_TRIPS', group_by: null, filters: { airline: 'Vietnam Airlines' } } },
    { id: 'BI-11', lang: 'vi', question: 'Liệt kê các vé hạng Business đã đặt.', plan: { is_bi_query: true, query_type: 'LIST_TRIPS', group_by: null, filters: { ticket_class: 'Business' } } },
    { id: 'BI-12', lang: 'vi', question: 'Tổng quan chi phí công tác toàn công ty hiện tại.', plan: { is_bi_query: true, query_type: 'GENERAL_STATS', group_by: null, filters: {} } },
    { id: 'BI-13', lang: 'vi', question: 'Chi phí các chuyến công tác đi Singapore (SIN) là bao nhiêu?', plan: { is_bi_query: true, query_type: 'COST_SUMMARY', group_by: null, filters: { destination: 'SIN' } } },
    { id: 'BI-14', lang: 'vi', question: 'Phòng Kinh Doanh có những chuyến bay nào trong tháng 12/2026?', plan: { is_bi_query: true, query_type: 'LIST_TRIPS', group_by: null, filters: { department: 'Kinh Doanh', month: '2026-12' } } },
    { id: 'BI-15', lang: 'vi', question: 'Thống kê các chuyến bay hạng Business trong tháng 12/2026.', plan: { is_bi_query: true, query_type: 'LIST_TRIPS', group_by: null, filters: { ticket_class: 'Business', month: '2026-12' } } },
    { id: 'BI-16', lang: 'vi', question: 'Đếm số vé chưa rõ giá của hãng Vietnam Airlines.', plan: { is_bi_query: true, query_type: 'MISSING_PRICE_AUDIT', group_by: null, filters: { airline: 'Vietnam Airlines', missing_price_only: true } } },
    { id: 'BI-17', lang: 'en', question: 'Show total corporate travel cost in December 2026.', plan: { is_bi_query: true, query_type: 'COST_SUMMARY', group_by: null, filters: { month: '2026-12' } } },
    { id: 'BI-18', lang: 'en', question: 'Break down travel trips and spend by airline.', plan: { is_bi_query: true, query_type: 'GROUP_BY_AIRLINE', group_by: 'airline', filters: {} } },
    { id: 'BI-19', lang: 'en', question: 'Audit all trips missing ticket prices.', plan: { is_bi_query: true, query_type: 'MISSING_PRICE_AUDIT', group_by: null, filters: { missing_price_only: true } } },
    { id: 'BI-20', lang: 'en', question: 'List all Business class flights to Singapore.', plan: { is_bi_query: true, query_type: 'LIST_TRIPS', group_by: null, filters: { ticket_class: 'Business', destination: 'SIN' } } }
  ];

  const bi_queries = biPromptsRaw.map(item => {
    const stats = executeBIQuery(sampleTrips50, item.plan, nowDate);
    return {
      id: item.id,
      lang: item.lang,
      question: item.question,
      ground_truth_plan: item.plan,
      expected_stats: {
        matched_count: stats.matched_count,
        total_cost_vnd: stats.total_cost_vnd,
        missing_price_trips: stats.missing_price_trips
      }
    };
  });

  const pr_prompts = [
    {
      id: 'PR-01',
      text: 'Cho mình xin phép đi công tác Hà Nội ngày 2026-12-20 đến 2026-12-22 để gặp khách hàng khối ngân hàng, dự trù 4500000 VND.',
      expected: { is_pr_request: true, destination_keywords: ['hà nội', 'ha noi', 'hanoi', 'han'], departure_date: '2026-12-20' }
    },
    {
      id: 'PR-02',
      text: 'Đề xuất đặt vé máy bay đi Đà Nẵng ngày 2026-12-18 tham dự hội thảo công nghệ AWS, chi phí dự kiến 3000000.',
      expected: { is_pr_request: true, destination_keywords: ['đà nẵng', 'da nang', 'danang', 'dad'], departure_date: '2026-12-18' }
    },
    {
      id: 'PR-03',
      text: 'Xin duyệt công tác Singapore ngày 2026-12-25 về ngày 2026-12-28 để họp đối tác chiến lược.',
      expected: { is_pr_request: true, destination_keywords: ['singapore', 'sin'], departure_date: '2026-12-25' }
    },
    {
      id: 'PR-04',
      text: 'Mình cần đặt vé bay ra Phú Quốc ngày 2026-12-19 để khảo sát chi nhánh mới, ngân sách 3500000 VND.',
      expected: { is_pr_request: true, destination_keywords: ['phú quốc', 'phu quoc', 'pqc'], departure_date: '2026-12-19' }
    },
    {
      id: 'PR-05',
      text: 'Requesting approval for a business trip to Tokyo on 2026-12-27 returning 2026-12-30 for partner onboarding.',
      expected: { is_pr_request: true, destination_keywords: ['tokyo', 'nrt', 'hnd'], departure_date: '2026-12-27' }
    },
    {
      id: 'PR-06',
      text: 'Xin tạo PR đặt vé đi Kuala Lumpur ngày 2026-12-21 kiểm tra vận hành kho.',
      expected: { is_pr_request: true, destination_keywords: ['kuala lumpur', 'kul'], departure_date: '2026-12-21' }
    },
    {
      id: 'PR-07',
      text: 'Chào buổi sáng mọi người, hôm nay team họp lúc mấy giờ vậy?',
      expected: { is_pr_request: false }
    },
    {
      id: 'PR-08',
      text: 'Cảm ơn bạn nhé, mình đã nhận được email hướng dẫn rồi.',
      expected: { is_pr_request: false }
    }
  ];

  const edit_prompts = [
    {
      id: 'EDIT-01',
      userText: 'Đổi chuyến TRIP-202612-021 sang số hiệu VN216 và giờ cất cánh thành 2026-12-12 14:30 giúp mình.',
      existingTrip: {
        trip_id: 'TRIP-202612-021',
        passenger_name: 'Nguyen Van A',
        airline: 'Vietnam Airlines',
        flight_number: 'VN214',
        departure_iata: 'SGN',
        arrival_iata: 'HAN',
        departure_time: '2026-12-12 08:30',
        arrival_time: '2026-12-12 10:40',
        pnr: 'ABC123',
        ticket_class: 'Economy',
        ticket_price: '1850000'
      },
      expected: {
        is_edit_request: true,
        updated_fields: {
          flight_number: 'VN216',
          departure_time: '2026-12-12 14:30'
        }
      }
    },
    {
      id: 'EDIT-02',
      userText: 'Cập nhật hạng vé chuyến TRIP-202612-022 lên Business và giá vé thành 4500000.',
      existingTrip: {
        trip_id: 'TRIP-202612-022',
        passenger_name: 'Tran Thi B',
        airline: 'Bamboo Airways',
        flight_number: 'QH204',
        departure_iata: 'HAN',
        arrival_iata: 'PQC',
        departure_time: '2026-12-14 09:00',
        arrival_time: '2026-12-14 11:10',
        pnr: 'XYZ789',
        ticket_class: 'Economy',
        ticket_price: '2900000'
      },
      expected: {
        is_edit_request: true,
        updated_fields: {
          ticket_class: 'Business',
          ticket_price: '4500000'
        }
      }
    }
  ];

  return {
    benchmark_now_iso: BENCHMARK_NOW_ISO,
    bi_queries,
    pr_prompts,
    edit_prompts
  };
}

async function main() {
  const positives = buildPositiveTickets();
  const negatives = buildNegativeFixtures();
  const htmlTasks = [];

  for (const p of positives) {
    const outPath = path.join(FIXTURES_DIR, p.file);
    if (p.type === 'image') {
      htmlTasks.push({
        outPath,
        html: renderBoardingPassHtml(p),
        fallbackLines: [
          `${p.airline} - BOARDING PASS | PNR: ${p.pnr}`,
          `PASSENGER: ${p.raw_passenger_name}`,
          `FLIGHT: ${p.flight_number} | ROUTE: ${p.departure_iata} (${p.departure_city_display}) -> ${p.arrival_iata} (${p.arrival_city_display})`,
          `DEPARTURE: ${p.departure_time} | ARRIVAL: ${p.arrival_time}`,
          `CLASS: ${p.ticket_class} | SEAT: ${p.seat} | ${p.ticket_price === 'Chưa rõ' ? 'FARE NOT PRINTED' : 'FARE: ' + p.ticket_price + ' VND'}`
        ]
      });
    } else {
      const pdfLines = [
        `${p.airline.toUpperCase()} - ELECTRONIC TICKET RECEIPT`,
        `Booking Reference (PNR): ${p.pnr}`,
        `Passenger Name: ${p.raw_passenger_name}`,
        `Flight Number: ${p.flight_number}`,
        `Route: ${p.departure_iata} to ${p.arrival_iata}`,
        `Departure Time: ${p.departure_time}`,
        `Arrival Time: ${p.arrival_time}`,
        `Cabin Class: ${p.ticket_class}`,
        p.ticket_price === 'Chưa rõ'
          ? 'Fare Information: Corporate Account (Fare Not Shown)'
          : `Total Ticket Price: ${p.ticket_price} VND`
      ];
      fs.writeFileSync(outPath, buildFlatePdf(pdfLines));
    }
  }

  for (const n of negatives) {
    const outPath = path.join(FIXTURES_DIR, n.file);
    if (n.copyFrom) {
      const imgDataUrl = 'data:image/png;base64,' + fs.readFileSync(n.copyFrom).toString('base64');
      htmlTasks.push({
        outPath,
        html: `<!DOCTYPE html><html><body style="margin:0;padding:0;width:640px;height:360px;overflow:hidden;"><img src="${imgDataUrl}" style="width:640px;height:360px;object-fit:cover;display:block;" /></body></html>`,
        fallbackLines: ['Photo Fixture', n.category]
      });
    } else if (n.type === 'image') {
      htmlTasks.push({
        outPath,
        html: renderNonTicketHtml(n),
        fallbackLines: n.fallbackLines
      });
    } else if (n.type === 'pdf') {
      fs.writeFileSync(outPath, buildFlatePdf(n.pdfLines));
    }
  }

  const renderBackend = await renderPngFixtures(htmlTasks);

  const groundTruth = {
    generated_at: new Date().toISOString(),
    render_backend: renderBackend,
    positives: positives.map(p => ({
      id: p.id,
      file: p.file,
      type: p.type,
      mimeType: p.mimeType,
      expected: {
        is_flight_ticket: true,
        passenger_name: p.passenger_name,
        airline: p.airline,
        flight_number: p.flight_number,
        departure_iata: p.departure_iata,
        arrival_iata: p.arrival_iata,
        departure_time: p.departure_time,
        pnr: p.pnr,
        ticket_class: p.ticket_class,
        ticket_price: p.ticket_price
      }
    })),
    negatives: negatives.map(n => ({
      id: n.id,
      file: n.file,
      type: n.type,
      mimeType: n.mimeType,
      category: n.category,
      expected: {
        is_flight_ticket: false
      }
    }))
  };

  const sampleTrips50 = buildSampleTrips50();
  const nlpBiDataset = buildNlpBiDataset(sampleTrips50);

  fs.writeFileSync(path.join(FIXTURES_DIR, 'ground_truth.json'), JSON.stringify(groundTruth, null, 2));
  fs.writeFileSync(path.join(FIXTURES_DIR, 'sample_trips_50.json'), JSON.stringify(sampleTrips50, null, 2));
  fs.writeFileSync(path.join(FIXTURES_DIR, 'nlp_bi_dataset.json'), JSON.stringify(nlpBiDataset, null, 2));

  console.log(`Generated ${positives.length} positives + ${negatives.length} negatives (${renderBackend})`);
  console.log(`Generated ${sampleTrips50.length} sample trips and ${nlpBiDataset.bi_queries.length} BI + ${nlpBiDataset.pr_prompts.length} PR + ${nlpBiDataset.edit_prompts.length} Edit prompts`);
}

main().catch(err => {
  console.error('Fixture generation failed:', err);
  process.exit(1);
});
