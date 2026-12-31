/* ═══════════════════════════════════════════════════════════════════════════
   Shahr Stars — Admin Panel application logic.
   Vanilla JS SPA. All actions call the real /api/admin/* endpoints.
   ═══════════════════════════════════════════════════════════════════════════ */
'use strict';

const TOKEN_KEY = 'ss_admin_token';
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const fmt = (n) => Number(n || 0).toLocaleString('fa-IR');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => '<span class="toman">' + fmt(n) + '</span>';

let CURRENT_CATEGORIES = [];

/* ── API ────────────────────────────────────────────────────────────────────── */
async function api(path, opts = {}) {
  const token = localStorage.getItem(TOKEN_KEY);
  const res = await fetch(path, {
    ...opts,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: 'Bearer ' + token } : {}),
      ...(opts.headers || {}),
    },
  });
  if (res.status === 401) { showLogin(); throw new Error('session منقضی'); }
  if (res.headers.get('content-type')?.includes('csv')) return await res.text();
  const data = await res.json().catch(() => ({ ok: false, error: 'پاسخ نامعتبر' }));
  if (!data.ok) throw new Error(data.error || 'خطا');
  return data.data;
}

/* ── Auth ──────────────────────────────────────────────────────────────────── */
function showLogin() {
  $('#login').style.display = 'flex';
  $('#app').classList.remove('show');
}
function showApp() {
  $('#login').style.display = 'none';
  $('#app').classList.add('show');
  navigate('dashboard');
}

$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('#loginError'); err.style.display = 'none';
  $('#loginBtn').disabled = true; $('#loginBtn').innerHTML = '<span class="spinner"></span>';
  try {
    const data = await api('/api/admin/login', { method: 'POST', body: JSON.stringify({ password: $('#loginPassword').value }) });
    localStorage.setItem(TOKEN_KEY, data.token);
    showApp();
  } catch (ex) {
    err.textContent = ex.message; err.style.display = 'block';
  } finally {
    $('#loginBtn').disabled = false; $('#loginBtn').textContent = 'ورود به پنل';
  }
});

$('#logoutBtn').addEventListener('click', () => {
  localStorage.removeItem(TOKEN_KEY);
  showLogin();
});

/* ── Modal ──────────────────────────────────────────────────────────────────── */
function openModal(title, bodyHtml, footHtml = '') {
  $('#modalTitle').textContent = title;
  $('#modalBody').innerHTML = bodyHtml;
  $('#modalFoot').innerHTML = footHtml;
  $('#modalOverlay').classList.add('show');
}
function closeModal() { $('#modalOverlay').classList.remove('show'); }
$('#modalClose').addEventListener('click', closeModal);
$('#modalOverlay').addEventListener('click', (e) => { if (e.target.id === 'modalOverlay') closeModal(); });

/* ── Router ─────────────────────────────────────────────────────────────────── */
const VIEWS = {
  dashboard: { title: 'داشبورد', sub: 'وضعیت لحظه‌ای فروشگاه', render: renderDashboard },
  products: { title: 'محصولات', sub: 'مدیریت محصولات و دسته‌بندی', render: renderProducts },
  pricing: { title: 'مدیریت قیمت', sub: 'نرخ گرام و قیمت‌های Fragment', render: renderPricing },
  orders: { title: 'سفارش‌ها', sub: 'مدیریت و پیگیری سفارشات', render: renderOrders },
  accounting: { title: 'حسابداری', sub: 'گزارش‌های مالی و تراکنش‌ها', render: renderAccounting },
  settings: { title: 'تنظیمات', sub: 'تنظیمات فروشگاه', render: renderSettings },
};

$$('[data-view]').forEach((el) => el.addEventListener('click', () => navigate(el.dataset.view)));

async function navigate(view) {
  $$('[data-view]').forEach((el) => el.classList.toggle('active', el.dataset.view === view));
  $('#viewTitle').textContent = VIEWS[view].title;
  $('#viewSub').textContent = VIEWS[view].sub;
  $('#topActions').innerHTML = '';
  $('#view').innerHTML = '<div class="card"><div class="empty"><span class="spinner"></span></div></div>';
  try {
    await VIEWS[view].render();
  } catch (ex) {
    $('#view').innerHTML = `<div class="alert alert-err">${esc(ex.message)}</div>`;
  }
}

function setTopAction(html) { $('#topActions').innerHTML = html; }

/* ═══════════════════════════════════════════════════════════════════════════
   DASHBOARD
   ═══════════════════════════════════════════════════════════════════════════ */
async function renderDashboard() {
  const d = await api('/api/admin/dashboard');
  const nobitexStatus = d.gram.is_valid
    ? '<span class="badge badge-green">متصل</span>'
    : '<span class="badge badge-red">قطع</span>';
  const fragStatus = d.fragment.errors > 0
    ? `<span class="badge badge-amber">${d.fragment.errors} خطای Fragment</span>`
    : '<span class="badge badge-green">ملت‌آرا</span>';

  $('#view').innerHTML = `
    <div class="grid grid-4">
      <div class="stat"><div class="label">نرخ گرام فعلی</div><div class="value gold">${money(d.gram.current_price)}</div><div class="meta">تومان / گرام · ${esc(d.gram.source)}</div></div>
      <div class="stat"><div class="label">هزینه واقعی هر گرام</div><div class="value">${money(d.gram.effective_cost_per_gram)}</div><div class="meta">تومان / گرام دریافتی</div></div>
      <div class="stat"><div class="label">نرخ قبلی</div><div class="value">${money(d.gram.previous_price)}</div><div class="meta">آخرین به‌روزرسانی: ${fmtDate(d.gram.last_updated)}</div></div>
      <div class="stat"><div class="label">میانگین موزون هزینه</div><div class="value">${money(d.gram.weighted_avg_cost_per_gram)}</div><div class="meta">بر اساس خریدها</div></div>
    </div>

    <div class="grid grid-3 mt">
      <div class="card"><div class="card-title">اتصال نوبیتکس ${nobitexStatus}</div>
        <div class="dim">وضعیت: ${esc(d.gram.status)}</div>
        <div class="dim">منبع: ${esc(d.gram.source)}</div>
        <div class="dim">حداقل خرید: ${d.gram.min_buy} گرام · کارمزد: ${d.gram.transfer_fee} گرام</div>
      </div>
      <div class="card"><div class="card-title">وضعیت Fragment ${fragStatus}</div>
        <div class="dim">محصولات: ${d.fragment.total}</div>
        <div class="dim">معتبر: ${d.fragment.valid}</div>
        <div class="dim">آخرین بررسی: ${fmtDate(d.fragment.last_checked)}</div>
      </div>
      <div class="card"><div class="card-title">وضعیت فروشگاه</div>
        <div class="row" style="justify-content:space-between;">
          <span class="muted">مشتریان</span><b>${d.counts.customers}</b>
          <span class="muted">سفارش‌ها</span><b>${d.counts.orders}</b>
          <span class="muted">در انتظار</span><b class="gold" style="color:var(--amber)">${d.counts.pending_orders}</b>
        </div>
      </div>
    </div>

    <div class="grid grid-4 mt">
      <div class="stat"><div class="label">مجموع فروش</div><div class="value green">${money(d.finance.total_sales)}</div></div>
      <div class="stat"><div class="label">مجموع هزینه‌ها</div><div class="value red">${money(d.finance.total_cost)}</div></div>
      <div class="stat"><div class="label">سود ناخالص</div><div class="value gold">${money(d.finance.gross_profit)}</div></div>
      <div class="stat"><div class="label">سود خالص</div><div class="value gold">${money(d.finance.net_profit)}</div></div>
    </div>
  `;
  setTopAction('<button class="btn btn-gold" onclick="refreshGram()">↻ به‌روزرسانی نرخ گرام</button>');
  window.refreshGram = refreshGram;
}

async function refreshGram() {
  try {
    await api('/api/admin/pricing/gram/refresh', { method: 'POST' });
    navigate('dashboard');
  } catch (e) { alert(e.message); }
}

function fmtDate(ts) {
  if (!ts) return '—';
  return new Date(ts * 1000).toLocaleString('fa-IR');
}

/* ═══════════════════════════════════════════════════════════════════════════
   PRODUCTS
   ═══════════════════════════════════════════════════════════════════════════ */
async function renderProducts() {
  const [products, cats] = await Promise.all([api('/api/admin/products'), api('/api/admin/categories')]);
  CURRENT_CATEGORIES = cats;
  setTopAction('<button class="btn btn-primary" onclick="productForm()">＋ افزودن محصول</button>');
  window.productForm = productForm;

  const catName = (id) => cats.find((c) => c.id === id)?.name ?? id;
  $('#view').innerHTML = `
    <div class="card">
      <div class="card-title">دسته‌بندی‌ها
        <button class="btn btn-sm btn-gold" onclick="categoryForm()">افزودن دسته‌بندی</button>
      </div>
      <div class="scroll-x"><table>
        <thead><tr><th>نام</th><th>نماد</th><th>ترتیب</th><th>وضعیت</th><th>عملیات</th></tr></thead>
        <tbody>
          ${cats.map((c) => `<tr>
            <td>${esc(c.name)}</td><td>${esc(c.icon)}</td><td>${c.sort_order}</td>
            <td>${c.is_active ? '<span class="badge badge-green">فعال</span>' : '<span class="badge badge-gray">غیرفعال</span>'}</td>
            <td><button class="btn btn-sm" onclick="categoryForm('${c.id}')">ویرایش</button>
                <button class="btn btn-sm btn-danger" onclick="deleteCategory('${c.id}')">حذف</button></td>
          </tr>`).join('')}
        </tbody>
      </table></div>
    </div>

    <div class="card mt">
      <div class="card-title">محصولات (${products.length})</div>
      <div class="scroll-x"><table>
        <thead><tr><th>نام</th><th>دسته‌بندی</th><th>هزینه خرید</th><th>سود</th><th>قیمت فروش</th><th>موجودی</th><th>وضعیت</th><th>عملیات</th></tr></thead>
        <tbody>
          ${products.map((p) => `<tr>
            <td>${esc(p.name)}</td>
            <td><span class="tag">${esc(catName(p.category_id))}</span></td>
            <td class="muted">${p.cost_toman != null ? money(p.cost_toman) : '—'}</td>
            <td class="muted">${esc(p.profit_method)} / ${p.profit_value}</td>
            <td class="gold" style="color:var(--gold-bright)">${money(p.sale_price_computed ?? p.sale_price)}</td>
            <td>${p.stock}</td>
            <td>${p.is_active ? '<span class="badge badge-green">فعال</span>' : '<span class="badge badge-gray">غیرفعال</span>'}</td>
            <td>
              <button class="btn btn-sm" onclick="productForm('${p.id}')">ویرایش</button>
              <button class="btn btn-sm" onclick="toggleProduct('${p.id}', ${!p.is_active})">${p.is_active ? 'غیرفعال' : 'فعال'}</button>
              <button class="btn btn-sm" onclick="recomputeProduct('${p.id}')">محاسبه</button>
              <button class="btn btn-sm btn-danger" onclick="deleteProduct('${p.id}')">حذف</button>
            </td>
          </tr>`).join('') || '<tr><td colspan="8" class="empty">موردی یافت نشد</td></tr>'}
        </tbody>
      </table></div>
    </div>
  `;
  window.categoryForm = categoryForm;
  window.deleteCategory = deleteCategory;
  window.toggleProduct = toggleProduct;
  window.recomputeProduct = recomputeProduct;
  window.deleteProduct = deleteProduct;
}

async function productForm(id) {
  const cats = CURRENT_CATEGORIES;
  let p = { cost_source: 'manual', profit_method: 'percent', profit_value: 10, round_to: 1000, gram_amount: 0, stock: 0, is_active: true, sort_order: 0, cost_toman: 0, cost_gram: 0 };
  if (id) p = await api('/api/admin/products/' + id);

  openModal(id ? 'ویرایش محصول' : 'افزودن محصول', `
    <div class="field"><label>نام محصول</label><input id="p_name" value="${esc(p.name ?? '')}"></div>
    <div class="form-row">
      <div class="field"><label>دسته‌بندی</label>
        <select id="p_category">${cats.map((c) => `<option value="${c.id}" ${p.category_id === c.id ? 'selected' : ''}>${esc(c.icon)} ${esc(c.name)}</option>`).join('')}</select>
      </div>
      <div class="field"><label>منبع هزینه</label>
        <select id="p_source">
          ${['fragment','manual','stars','labor','gram','reaction'].map((s) => `<option value="${s}" ${p.cost_source === s ? 'selected' : ''}>${s}</option>`).join('')}
        </select>
      </div>
    </div>
    <div class="form-row">
      <div class="field"><label>هزینه خرید (تومان)</label><input type="number" id="p_cost_toman" value="${p.cost_toman ?? 0}"></div>
      <div class="field"><label>هزینه خرید (گرام)</label><input type="number" id="p_cost_gram" value="${p.cost_gram ?? 0}" step="0.000001"></div>
    </div>
    <div class="form-row">
      <div class="field"><label>مقدار گرام</label><input type="number" id="p_gram_amount" value="${p.gram_amount ?? 0}" step="0.000001"></div>
      <div class="field"><label>سود (%) یا مبلغ</label><input type="number" id="p_profit_value" value="${p.profit_value ?? 0}"></div>
    </div>
    <div class="form-row">
      <div class="field"><label>روش سود</label>
        <select id="p_method">
          ${['percent','fixed','tiered','manual'].map((m) => `<option value="${m}" ${p.profit_method === m ? 'selected' : ''}>${m}</option>`).join('')}
        </select>
      </div>
      <div class="field"><label>گرد کردن (تومان)</label>
        <select id="p_round">
          ${[0,1000,5000,10000].map((r) => `<option value="${r}" ${p.round_to === r ? 'selected' : ''}>${r === 0 ? 'None' : r}</option>`).join('')}
        </select>
      </div>
    </div>
    <div class="field"><label>قیمت فروش دستی (وقتی روش = manual)</label><input type="number" id="p_sale_price" value="${p.sale_price ?? ''}"></div>
    <div class="field"><label>توضیحات</label><textarea id="p_desc">${esc(p.description ?? '')}</textarea></div>
    <div class="form-row">
      <div class="field"><label>موجودی</label><input type="number" id="p_stock" value="${p.stock ?? 0}"></div>
      <div class="field"><label>ترتیب</label><input type="number" id="p_sort" value="${p.sort_order ?? 0}"></div>
    </div>
    <div class="field"><label>تصویر (URL)</label><input id="p_image" value="${esc(p.image_url ?? '')}"></div>
  `, `<button class="btn" onclick="closeModal()">انصراف</button><button class="btn btn-primary" onclick="saveProduct('${id || ''}')">ذخیره</button>`);

  window.saveProduct = saveProduct;
}

async function saveProduct(id) {
  const body = {
    name: $('#p_name').value, category_id: $('#p_category').value, cost_source: $('#p_source').value,
    cost_toman: numOr($('#p_cost_toman').value, 0), cost_gram: numOr($('#p_cost_gram').value, 0),
    gram_amount: numOr($('#p_gram_amount').value, 0), profit_value: numOr($('#p_profit_value').value, 0),
    profit_method: $('#p_method').value, round_to: Number($('#p_round').value),
    sale_price: $('#p_sale_price').value ? numOr($('#p_sale_price').value, 0) : null,
    description: $('#p_desc').value || null, stock: numOr($('#p_stock').value, 0),
    sort_order: numOr($('#p_sort').value, 0), image_url: $('#p_image').value || null,
    is_active: true,
  };
  try {
    if (id) await api('/api/admin/products/' + id, { method: 'PUT', body: JSON.stringify(body) });
    else await api('/api/admin/products', { method: 'POST', body: JSON.stringify(body) });
    closeModal(); navigate('products');
  } catch (e) { alert(e.message); }
}

function numOr(v, d) { const n = Number(v); return Number.isFinite(n) ? n : d; }

async function toggleProduct(id, active) {
  try { await api('/api/admin/products/' + id + '/active', { method: 'POST', body: JSON.stringify({ active }) }); navigate('products'); }
  catch (e) { alert(e.message); }
}
async function recomputeProduct(id) {
  try { await api('/api/admin/products/' + id + '/recompute', { method: 'POST' }); navigate('products'); }
  catch (e) { alert(e.message); }
}
async function deleteProduct(id) {
  if (!confirm('حذف محصول را تأیید می‌کنید؟')) return;
  try { await api('/api/admin/products/' + id, { method: 'DELETE' }); navigate('products'); }
  catch (e) { alert(e.message); }
}

function categoryForm(id) {
  const c = id ? CURRENT_CATEGORIES.find((x) => x.id === id) : { name: '', icon: '', sort_order: 0, description: '', is_active: 1 };
  openModal(id ? 'ویرایش دسته‌بندی' : 'افزودن دسته‌بندی', `
    <div class="field"><label>نام</label><input id="c_name" value="${esc(c.name)}"></div>
    <div class="form-row">
      <div class="field"><label>نماد (emoji)</label><input id="c_icon" value="${esc(c.icon)}"></div>
      <div class="field"><label>ترتیب</label><input type="number" id="c_sort" value="${c.sort_order}"></div>
    </div>
    <div class="field"><label>توضیحات</label><input id="c_desc" value="${esc(c.description ?? '')}"></div>
  `, `<button class="btn" onclick="closeModal()">انصراف</button><button class="btn btn-primary" onclick="saveCategory('${id || ''}')">ذخیره</button>`);
  window.saveCategory = saveCategory;
}
async function saveCategory(id) {
  const body = { name: $('#c_name').value, icon: $('#c_icon').value, sort_order: numOr($('#c_sort').value, 0), description: $('#c_desc').value };
  try {
    if (id) await api('/api/admin/categories/' + id, { method: 'PUT', body: JSON.stringify(body) });
    else await api('/api/admin/categories', { method: 'POST', body: JSON.stringify(body) });
    closeModal(); navigate('products');
  } catch (e) { alert(e.message); }
}
async function deleteCategory(id) {
  if (!confirm('حذف دسته‌بندی را تأیید می‌کنید؟')) return;
  try { await api('/api/admin/categories/' + id, { method: 'DELETE' }); navigate('products'); }
  catch (e) { alert(e.message); }
}

/* ═══════════════════════════════════════════════════════════════════════════
   PRICING
   ═══════════════════════════════════════════════════════════════════════════ */
async function renderPricing() {
  const data = await api('/api/admin/pricing');
  const g = data.gram;
  const cur = data.current;
  const frag = data.fragment;

  $('#view').innerHTML = `
    <div class="card">
      <div class="card-title">نرخ گرام (نوبیتکس)
        <span>${cur && cur.is_valid ? '<span class="badge badge-green">معتبر</span>' : '<span class="badge badge-red">قطع / نامعتبر</span>'}</span>
      </div>
      <div class="grid grid-4">
        <div class="stat"><div class="label">نرخ فعلی</div><div class="value gold">${money(cur?.price_toman ?? 0)}</div><div class="meta">تومان / گرام</div></div>
        <div class="stat"><div class="label">نرخ قبلی</div><div class="value">${money(cur?.previous_price ?? 0)}</div></div>
        <div class="stat"><div class="label">هزینه واقعی هر گرام</div><div class="value">${money(g.effective_cost_per_gram)}</div><div class="meta">تومان / گرام دریافتی</div></div>
        <div class="stat"><div class="label">میانگین موزون</div><div class="value">${money(g.weighted_avg_cost_per_gram)}</div></div>
      </div>
      <div class="dim mt">آخرین به‌روزرسانی: ${fmtDate(cur?.last_updated)} · منبع: ${esc(cur?.source ?? '—')}</div>
      <div class="row mt">
        <input id="gramManual" type="number" placeholder="نرخ دستی (تومان)" style="max-width:200px">
        <button class="btn btn-primary" onclick="setGramManual()">ثبت دستی</button>
        <button class="btn btn-gold" onclick="refreshGramPricing()">↻ دریافت خودکار</button>
        <button class="btn" onclick="gramHistory()">تاریخچه</button>
      </div>
    </div>

    <div class="card mt">
      <div class="card-title">تنظیمات محاسبه گرام
        <button class="btn btn-sm btn-gold" onclick="saveGramSettings()">ذخیره</button>
      </div>
      <div class="form-row">
        <div class="field"><label>حداقل خرید (گرام)</label><input id="gs_minbuy" type="number" step="0.01" value="${g.min_buy}"></div>
        <div class="field"><label>کارمزد انتقال (گرام)</label><input id="gs_fee" type="number" step="0.01" value="${g.transfer_fee}"></div>
      </div>
      <div class="field"><label>بازه بررسی قیمت (دقیقه)</label><input id="gs_interval" type="number" value="${await getInterval()}"></div>
    </div>

    <div class="card mt">
      <div class="card-title">قیمت‌های Fragment
        <button class="btn btn-sm btn-gold" onclick="syncFragment()">↻ به‌روزرسانی</button>
      </div>
      <div class="dim">Fragment API عمومی رسمی ندارد؛ در صورت عدم دسترسی، قیمت به صورت دستی ثبت می‌شود.</div>
      <div class="scroll-x mt"><table>
        <thead><tr><th>محصول</th><th>هزینه (گرام)</th><th>هزینه (تومان)</th><th>منبع</th><th>وضعیت</th><th>عملیات</th></tr></thead>
        <tbody>
          ${frag.map((f) => `<tr>
            <td>${esc(f.product_key)}</td>
            <td>${f.cost_gram ?? '—'}</td>
            <td class="muted">${f.cost_toman != null ? money(f.cost_toman) : '—'}</td>
            <td>${f.source === 'fragment' ? '<span class="badge badge-blue">fragment</span>' : '<span class="badge badge-gold">manual</span>'}</td>
            <td>${f.is_valid ? '<span class="badge badge-green">معتبر</span>' : '<span class="badge badge-amber">ناممعتبر</span>'} ${f.last_error ? '<div class="dim">' + esc(f.last_error) + '</div>' : ''}</td>
            <td><button class="btn btn-sm" onclick="fragForm('${f.product_key}', ${f.cost_gram ?? 0}, ${f.auto_fetch})">ویرایش</button></td>
          </tr>`).join('') || '<tr><td colspan="6" class="empty">موردی یافت نشد</td></tr>'}
        </tbody>
      </table></div>
    </div>
  `;
  window.setGramManual = setGramManual;
  window.refreshGramPricing = refreshGramPricing;
  window.gramHistory = gramHistory;
  window.saveGramSettings = saveGramSettings;
  window.syncFragment = syncFragment;
  window.fragForm = fragForm;
}

async function getInterval() {
  const s = await api('/api/admin/settings');
  return s.price_update_minutes;
}
async function setGramManual() {
  const price = numOr($('#gramManual').value, 0);
  try { await api('/api/admin/pricing/gram', { method: 'POST', body: JSON.stringify({ price }) }); navigate('pricing'); }
  catch (e) { alert(e.message); }
}
async function refreshGramPricing() {
  try { await api('/api/admin/pricing/gram/refresh', { method: 'POST' }); navigate('pricing'); }
  catch (e) { alert(e.message); }
}
async function saveGramSettings() {
  const s = await api('/api/admin/settings');
  try {
    await api('/api/admin/settings', { method: 'PUT', body: JSON.stringify({
      gram_min_buy: $('#gs_minbuy').value, gram_transfer_fee: $('#gs_fee').value, price_update_minutes: $('#gs_interval').value,
      shop_name: s.shop_name, shop_tagline: s.shop_tagline,
    }) });
    alert('تنظیمات ذخیره شد'); navigate('pricing');
  } catch (e) { alert(e.message); }
}
async function syncFragment() {
  try { await api('/api/admin/pricing/fragment', { method: 'POST', body: JSON.stringify({}) }); navigate('pricing'); }
  catch (e) { alert(e.message); }
}
function fragForm(key, costGram, auto) {
  openModal('ویرایش قیمت Fragment', `
    <div class="field"><label>کلید محصول</label><input value="${esc(key)}" disabled></div>
    <div class="field"><label>هزینه خرید (gram)</label><input type="number" step="0.00000001" id="f_cost" value="${costGram}"></div>
    <div class="field"><label>دریافت خودکار از Fragment</label>
      <select id="f_auto"><option value="0" ${!auto ? 'selected' : ''}>غیرفعال</option><option value="1" ${auto ? 'selected' : ''}>فعال</option></select>
    </div>
  `, `<button class="btn" onclick="closeModal()">انصراف</button><button class="btn btn-primary" onclick="saveFrag('${key}')">ذخیره</button>`);
  window.saveFrag = saveFrag;
}
async function saveFrag(key) {
  try {
    await api('/api/admin/pricing/fragment/' + key, { method: 'PUT', body: JSON.stringify({ cost_gram: numOr($('#f_cost').value, 0), auto_fetch: $('#f_auto').value === '1' }) });
    closeModal(); navigate('pricing');
  } catch (e) { alert(e.message); }
}
async function gramHistory() {
  const rows = await api('/api/admin/pricing/gram/history?limit=50');
  openModal('تاریخچه نرخ گرام', `<div class="scroll-x"><table>
    <thead><tr><th>زمان</th><th>قیمت</th><th>منبع</th><th>وضعیت</th></tr></thead>
    <tbody>${rows.map((r) => `<tr><td>${fmtDate(r.created_at)}</td><td>${money(r.price_toman)}</td><td>${esc(r.source)}</td><td>${r.is_valid ? '<span class="badge badge-green">معتبر</span>' : '<span class="badge badge-gray">نامعتبر</span>'}</td></tr>`).join('')}</tbody>
  </table></div>`, '<button class="btn" onclick="closeModal()">بستن</button>');
}

/* ═══════════════════════════════════════════════════════════════════════════
   ORDERS
   ═══════════════════════════════════════════════════════════════════════════ */
async function renderOrders() {
  setTopAction('<select id="orderFilter" style="max-width:200px"><option value="">همه وضعیت‌ها</option><option value="pending">در انتظار</option><option value="paid">پرداخت‌شده</option><option value="delivering">در حال تحویل</option><option value="delivered">تحویل‌شده</option><option value="rejected">رد‌شده</option></select>');
  const orders = await api('/api/admin/orders?limit=200');
  drawOrders(orders);
  $('#orderFilter')?.addEventListener('change', async (e) => {
    const s = e.target.value;
    const list = s ? await api('/api/admin/orders?status=' + s + '&limit=200') : await api('/api/admin/orders?limit=200');
    drawOrders(list);
  });

  function drawOrders(list) {
    $('#view').innerHTML = `<div class="card">
      <div class="card-title">سفارش‌ها (${list.length})</div>
      <div class="scroll-x"><table>
        <thead><tr><th>شماره</th><th>محصول</th><th>مشتری</th><th>مبلغ</th><th>وضعیت</th><th>تحویل</th><th>عملیات</th></tr></thead>
        <tbody>${list.map((o) => `<tr>
          <td class="muted">${esc(o.id)}</td>
          <td>${esc(o.product_name)}</td>
          <td>${o.telegram_id ?? '—'}</td>
          <td class="gold" style="color:var(--gold-bright)">${money(o.total_price)}</td>
          <td>${statusBadge(o.status)}</td>
          <td>${o.delivery_status}</td>
          <td><button class="btn btn-sm" onclick="orderForm('${o.id}')">مدیریت</button></td>
        </tr>`).join('') || '<tr><td colspan="7" class="empty">موردی یافت نشد</td></tr>'}</tbody>
      </table></div>
    </div>`;
    window.orderForm = orderForm;
  }
}

function statusBadge(s) {
  const map = { pending: ['badge-amber', 'در انتظار'], paid: ['badge-blue', 'پرداخت‌شده'], delivering: ['badge-blue', 'در حال تحویل'], delivered: ['badge-green', 'تحویل‌شده'], cancelled: ['badge-gray', 'لغو'], rejected: ['badge-red', 'رد'] };
  const [cls, txt] = map[s] || ['badge-gray', s];
  return `<span class="badge ${cls}">${txt}</span>`;
}

async function orderForm(id) {
  const o = await api('/api/admin/orders/' + id);
  openModal('مدیریت سفارش', `
    <div class="card" style="background:var(--bg-elev2);">
      <div class="between"><span class="muted">شماره سفارش</span><b>${esc(o.id)}</b></div>
      <div class="between mt"><span class="muted">محصول</span><b>${esc(o.product_name)}</b></div>
      <div class="between"><span class="muted">تعداد</span><b>${o.quantity}</b></div>
      <div class="between"><span class="muted">مبلغ</span><b class="gold" style="color:var(--gold-bright)">${money(o.total_price)}</b></div>
      <div class="between"><span class="muted">هزینه</span><b>${money(o.cost_toman)}</b></div>
      <div class="between"><span class="muted">گیرنده</span><b>${esc(o.recipient ?? '—')}</b></div>
      <div class="between"><span class="muted">وضعیت</span>${statusBadge(o.status)}</div>
    </div>
    <div class="form-row mt">
      <div class="field"><label>وضعیت سفارش</label>
        <select id="o_status"><option value="" ${o.status === '' ? 'selected' : ''}>—</option>
          ${['pending','paid','delivering','delivered','cancelled','rejected'].map((s) => `<option value="${s}" ${o.status === s ? 'selected' : ''}>${s}</option>`).join('')}
        </select></div>
      <div class="field"><label>وضعیت پرداخت</label>
        <select id="o_pay"><option value="unpaid" ${o.payment_status === 'unpaid' ? 'selected' : ''}>پرداخت‌نشده</option><option value="paid" ${o.payment_status === 'paid' ? 'selected' : ''}>پرداخت‌شده</option></select></div>
    </div>
    <div class="form-row">
      <div class="field"><label>کد پیگیری</label><input id="o_track" value="${esc(o.tracking_code ?? '')}"></div>
      <div class="field"><label>گیرنده (تغییر)</label><input id="o_recipient" value="${esc(o.recipient ?? '')}"></div>
    </div>
    <div class="field"><label>توضیحات</label><textarea id="o_notes">${esc(o.notes ?? '')}</textarea></div>
  `, `<button class="btn" onclick="closeModal()">انصراف</button><button class="btn btn-primary" onclick="saveOrder('${id}')">ذخیره</button>`);
  window.saveOrder = saveOrder;
}
async function saveOrder(id) {
  const body = { status: $('#o_status').value, payment_status: $('#o_pay').value, tracking_code: $('#o_track').value, recipient: $('#o_recipient').value, notes: $('#o_notes').value };
  try { await api('/api/admin/orders/' + id, { method: 'PUT', body: JSON.stringify(body) }); closeModal(); navigate('orders'); }
  catch (e) { alert(e.message); }
}

/* ═══════════════════════════════════════════════════════════════════════════
   ACCOUNTING
   ═══════════════════════════════════════════════════════════════════════════ */
async function renderAccounting() {
  const a = await api('/api/admin/accounting?days=90');
  const tx = await api('/api/admin/transactions?limit=200');

  $('#view').innerHTML = `
    <div class="grid grid-4">
      <div class="stat"><div class="label">مجموع فروش</div><div class="value green">${money(a.total_sales)}</div></div>
      <div class="stat"><div class="label">سود ناخالص</div><div class="value gold">${money(a.total_profit)}</div></div>
      <div class="stat"><div class="label">هزینه خدمات</div><div class="value red">${money(a.total_service_cost)}</div></div>
      <div class="stat"><div class="label">هزینه انتقال</div><div class="value red">${money(a.total_transfer_cost)}</div></div>
    </div>

    <div class="grid grid-3 mt">
      <div class="stat"><div class="label">گرام خریداری‌شده</div><div class="value">${a.total_gram_purchased}</div></div>
      <div class="stat"><div class="label">گرام دریافتی</div><div class="value">${a.total_gram_received}</div></div>
      <div class="stat"><div class="label">میانگین موزون / گرام</div><div class="value gold">${money(a.weighted_avg_cost_per_gram)}</div></div>
    </div>

    <div class="card mt">
      <div class="card-title">سود بر اساس محصول
        <button class="btn btn-sm" onclick="exportCsv('transactions')">CSV تراکنش‌ها</button>
        <button class="btn btn-sm" onclick="exportCsv('orders')">CSV سفارش‌ها</button>
      </div>
      <div class="scroll-x"><table>
        <thead><tr><th>محصول</th><th>فروش</th><th>سود</th></tr></thead>
        <tbody>${a.profit_by_product.map((p) => `<tr><td>${esc(p.product_name)}</td><td>${money(p.sales)}</td><td class="gold" style="color:var(--gold-bright)">${money(p.profit)}</td></tr>`).join('') || '<tr><td colspan="3" class="empty">موردی یافت نشد</td></tr>'}</tbody>
      </table></div>
    </div>

    <div class="card mt">
      <div class="card-title">تراکنش‌ها (${tx.length})</div>
      <div class="scroll-x"><table>
        <thead><tr><th>زمان</th><th>نوع</th><th>مرجع</th><th>مبلغ</th><th>توضیح</th></tr></thead>
        <tbody>${tx.map((t) => `<tr>
          <td class="muted">${fmtDate(t.created_at)}</td>
          <td><span class="tag">${esc(t.type)}</span></td>
          <td class="muted">${esc(t.reference ?? '—')}</td>
          <td style="color:${Number(t.amount_toman) >= 0 ? 'var(--green)' : 'var(--red)'}">${money(t.amount_toman)}</td>
          <td class="muted">${esc(t.description ?? '')}</td>
        </tr>`).join('') || '<tr><td colspan="5" class="empty">موردی یافت نشد</td></tr>'}</tbody>
      </table></div>
    </div>
  `;
  window.exportCsv = exportCsv;
}

async function exportCsv(type) {
  try {
    const csv = await api('/api/admin/export?type=' + type);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = type + '.csv'; a.click();
    URL.revokeObjectURL(url);
  } catch (e) { alert(e.message); }
}

/* ═══════════════════════════════════════════════════════════════════════════
   SETTINGS
   ═══════════════════════════════════════════════════════════════════════════ */
async function renderSettings() {
  const s = await api('/api/admin/settings');
  $('#view').innerHTML = `
    <div class="card">
      <div class="card-title">تنظیمات فروشگاه</div>
      <div class="form-row">
        <div class="field"><label>نام فروشگاه</label><input id="s_name" value="${esc(s.shop_name)}"></div>
        <div class="field"><label">تگ‌لاین</label><input id="s_tagline" value="${esc(s.shop_tagline)}"></div>
      </div>
      <div class="form-row">
        <div class="field"><label>حداقل خرید (گرام)</label><input type="number" step="0.01" id="s_minbuy" value="${s.gram_min_buy}"></div>
        <div class="field"><label>کارمزد انتقال (گرام)</label><input type="number" step="0.01" id="s_fee" value="${s.gram_transfer_fee}"></div>
      </div>
      <div class="field"><label>بازه به‌روزرسانی قیمت (دقیقه)</label><input type="number" id="s_interval" value="${s.price_update_minutes}"></div>
      <button class="btn btn-primary" onclick="saveSettings()">ذخیره تنظیمات</button>
    </div>
    <div class="card mt">
      <div class="card-title">فعالیت‌های مدیریتی</div>
      <div class="dim">هر تغییر در پنل در این گزارش ثبت می‌شود.</div>
    </div>
  `;
  window.saveSettings = saveSettings;
}
async function saveSettings() {
  try {
    await api('/api/admin/settings', { method: 'PUT', body: JSON.stringify({
      shop_name: $('#s_name').value, shop_tagline: $('#s_tagline').value,
      gram_min_buy: $('#s_minbuy').value, gram_transfer_fee: $('#s_fee').value, price_update_minutes: $('#s_interval').value,
    }) });
    alert('تنظیمات ذخیره شد');
  } catch (e) { alert(e.message); }
}

/* ── Boot ───────────────────────────────────────────────────────────────────── */
if (localStorage.getItem(TOKEN_KEY)) showApp(); else showLogin();
