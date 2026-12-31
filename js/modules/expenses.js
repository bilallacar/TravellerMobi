// js/modules/expenses.js

import { state } from '../state.js';
import { config } from '../../config.js';
import * as db from '../../db.js';
import { showToast, convertCurrency, escapeHtml, compressImage } from '../utils.js';
import { renderBalanceSheet } from './balance.js';
import { triggerHaptic } from './native.js';

const RECEIPT_ALLOWED_CURRENCIES = new Set(['EUR', 'USD', 'TRY', 'GBP', 'JPY']);

function isActiveProOrAdmin() {
    if (state.isAdmin) return true;
    const profile = state.userProfile;
    if (!profile || profile.plan !== 'pro') return false;
    if (profile.plan_expires_at) {
        const expTime = new Date(profile.plan_expires_at).getTime();
        if (Number.isFinite(expTime) && expTime <= Date.now()) return false;
    }
    return true;
}

export function resetReceiptScannerUI() {
    const badge = document.getElementById('expense-receipt-plan-badge');
    const hint = document.getElementById('expense-receipt-hint');
    const statusEl = document.getElementById('expense-receipt-status');
    const upgradeBanner = document.getElementById('expense-pro-upgrade-banner');
    const upgradeDetails = document.getElementById('expense-pro-upgrade-details');
    const camInput = document.getElementById('expense-receipt-camera-input');
    const galInput = document.getElementById('expense-receipt-gallery-input');
    const camBtn = document.getElementById('btn-expense-scan-camera');
    const galBtn = document.getElementById('btn-expense-scan-gallery');

    const proActive = isActiveProOrAdmin();
    if (badge) {
        badge.className = proActive ? 'plan-badge-pro' : 'plan-badge-free';
        badge.textContent = state.isAdmin ? 'Pro AI (Yönetici)' : (proActive ? 'Pro AI' : 'Ücretsiz · Kendi API');
    }
    if (hint) {
        hint.textContent = proActive
            ? 'Pro AI aktif: Fiş veya fatura fotoğrafı seçin; tutar, para birimi, tarih ve kategori otomatik dolsun. Fotoğraf sunucuda saklanmaz.'
            : 'Ücretsiz pakette kendi Mobi AI API anahtarınızla fiş/fatura okutabilirsiniz. Fotoğraf sunucuda saklanmaz.';
    }
    if (statusEl) {
        statusEl.textContent = '';
        statusEl.className = 'expense-receipt-status hidden';
    }
    if (upgradeBanner) upgradeBanner.classList.add('hidden');
    if (upgradeDetails) upgradeDetails.classList.add('hidden');
    if (camInput) camInput.value = '';
    if (galInput) galInput.value = '';
    if (camBtn) camBtn.disabled = false;
    if (galBtn) galBtn.disabled = false;
}

function setReceiptStatus(message, type = 'info') {
    const statusEl = document.getElementById('expense-receipt-status');
    if (!statusEl) return;
    if (!message) {
        statusEl.textContent = '';
        statusEl.className = 'expense-receipt-status hidden';
        return;
    }
    statusEl.textContent = message;
    statusEl.className = `expense-receipt-status is-${type}`;
}

function showProUpgradeBanner(title, description) {
    const banner = document.getElementById('expense-pro-upgrade-banner');
    const titleEl = document.getElementById('expense-pro-upgrade-title');
    const descEl = document.getElementById('expense-pro-upgrade-desc');
    if (!banner) return;
    if (titleEl && title) titleEl.textContent = title;
    if (descEl && description) descEl.textContent = description;
    banner.classList.remove('hidden');
    if (window.lucide) window.lucide.createIcons();
}

function fileToBase64Payload(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
            const dataUrl = String(reader.result || '');
            const idx = dataUrl.indexOf(',');
            if (idx === -1) {
                reject(new Error('Görsel okunamadı.'));
                return;
            }
            const header = dataUrl.slice(0, idx);
            const mimeMatch = header.match(/data:([^;]+);base64/i);
            resolve({
                mimeType: (mimeMatch ? mimeMatch[1] : (file.type || 'image/jpeg')).toLowerCase(),
                imageBase64: dataUrl.slice(idx + 1)
            });
        };
        reader.onerror = () => reject(new Error('Görsel dosyası okunamadı.'));
        reader.readAsDataURL(file);
    });
}

function parseFlexibleAmount(rawVal) {
    if (typeof rawVal === 'number') {
        return Number.isFinite(rawVal) && rawVal > 0 ? rawVal : NaN;
    }
    let s = String(rawVal ?? '').replace(/[^\d.,]/g, '');
    if (!s) return NaN;
    const lastDot = s.lastIndexOf('.');
    const lastComma = s.lastIndexOf(',');
    if (lastDot !== -1 && lastComma !== -1) {
        if (lastComma > lastDot) {
            // European/Turkish: 1.250,50
            s = s.replace(/\./g, '').replace(',', '.');
        } else {
            // US/UK: 1,250.50
            s = s.replace(/,/g, '');
        }
    } else if (lastComma !== -1) {
        const decPart = s.slice(lastComma + 1);
        s = decPart.length <= 2 ? s.replace(',', '.') : s.replace(/,/g, '');
    } else if (lastDot !== -1) {
        const parts = s.split('.');
        if (parts.length > 2) {
            const last = parts.pop();
            s = last.length <= 2 ? `${parts.join('')}.${last}` : `${parts.join('')}${last}`;
        }
    }
    return Number(s);
}

function normalizeClientReceiptData(raw, categoryNames) {
    const obj = (raw && typeof raw === 'object') ? raw : {};
    let amount = parseFlexibleAmount(obj.amount);
    amount = (Number.isFinite(amount) && amount > 0) ? Math.round(amount * 100) / 100 : null;

    let currency = String(obj.currency || '').trim().toUpperCase();
    if (currency === 'TL' || currency === '₺') currency = 'TRY';
    if (currency === '€') currency = 'EUR';
    if (currency === '$') currency = 'USD';
    if (currency === '£') currency = 'GBP';
    if (currency === '¥') currency = 'JPY';
    if (!RECEIPT_ALLOWED_CURRENCIES.has(currency)) currency = '';

    let date = String(obj.date || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) date = '';

    const merchant = String(obj.merchant || '').trim().slice(0, 80);
    const title = String(obj.title || merchant || '').trim().slice(0, 120);
    const items_summary = String(obj.items_summary || '').trim().slice(0, 180);

    let category = String(obj.category || '').trim();
    if (Array.isArray(categoryNames) && categoryNames.length > 0 && category) {
        const lower = category.toLocaleLowerCase('tr-TR');
        const exact = categoryNames.find(c => c.toLocaleLowerCase('tr-TR') === lower);
        const partial = exact || categoryNames.find(c => {
            const cl = c.toLocaleLowerCase('tr-TR');
            return cl.includes(lower) || lower.includes(cl);
        });
        category = partial || '';
    }

    return {
        is_receipt: obj.is_receipt !== false,
        title,
        merchant,
        amount,
        currency,
        category,
        date,
        items_summary,
        confidence: String(obj.confidence || 'medium').toLowerCase()
    };
}

async function scanReceiptWithOwnGeminiKey({ imageBase64, mimeType, categoryNames }) {
    const apiKey = (config.geminiApiKey || '').trim();
    if (!apiKey) {
        const err = new Error('API anahtarı tanımlı değil.');
        err.reason = 'MISSING_KEY';
        throw err;
    }

    const model = config.geminiModel || 'gemini-2.5-flash';
    const safeCategories = categoryNames.length > 0
        ? categoryNames.slice(0, 20).join(', ')
        : 'Yemek, Konaklama, Ulaşım, Aktivite, Alışveriş, Diğer';

    const prompt = [
        'Sen bir seyahat masraf fişi/faturası ayrıştırma uzmanısın.',
        'Görseldeki fiş, fatura, restoran adisyonu veya ödeme makbuzundan aşağıdaki bilgileri çıkar ve YALNIZCA geçerli bir JSON objesi döndür:',
        '{',
        '  "is_receipt": true,',
        '  "title": "Kısa ve net harcama açıklaması (Türkçe)",',
        '  "merchant": "İşletme / mekan adı",',
        '  "amount": 125.50,',
        '  "currency": "TRY | EUR | USD | GBP | JPY (listede yoksa boş bırak)",',
        `  "category": "Şu listeden en uygun tek kategori adını birebir seç: ${safeCategories}",`,
        '  "date": "YYYY-MM-DD (okunamıyorsa boş string)",',
        '  "items_summary": "Alınan ana kalemlerin 1 kısa satırlık özeti",',
        '  "confidence": "high | medium | low"',
        '}',
        'Kurallar: amount mutlaka ödenecek GENEL TOPLAM olmalı. Görsel fiş değilse is_receipt: false döndür. JSON dışında metin ekleme.'
    ].join('\n');

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            contents: [{
                role: 'user',
                parts: [
                    { text: prompt },
                    {
                        inlineData: {
                            mimeType: mimeType === 'image/jpg' ? 'image/jpeg' : mimeType,
                            data: imageBase64
                        }
                    }
                ]
            }],
            generationConfig: {
                temperature: 0.1,
                responseMimeType: 'application/json'
            }
        })
    });

    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
        const errMsg = payload?.error?.message || `Gemini API hatası (${response.status})`;
        const err = new Error(errMsg);
        err.httpStatus = response.status;
        if (response.status === 429 || /quota|rate|resource_exhausted/i.test(errMsg)) {
            err.reason = 'QUOTA_EXCEEDED';
        } else if (response.status === 400 || response.status === 401 || response.status === 403 || /api key|permission|invalid/i.test(errMsg)) {
            err.reason = 'INVALID_KEY';
        } else {
            err.reason = 'API_ERROR';
        }
        throw err;
    }

    const rawText = payload?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    if (!rawText) {
        const err = new Error('Yapay zeka boş yanıt döndürdü.');
        err.reason = 'EMPTY_RESPONSE';
        throw err;
    }

    const cleaned = rawText
        .replace(/^```json\s*/i, '')
        .replace(/^```\s*/i, '')
        .replace(/```$/i, '')
        .trim();

    return normalizeClientReceiptData(JSON.parse(cleaned), categoryNames);
}

function applyReceiptDataToForm(data, quota = null) {
    if (!data || (data.is_receipt === false && !data.amount)) {
        setReceiptStatus('Görselde okunabilir bir fiş veya tutar bulunamadı. Daha net ve aydınlık bir fotoğraf deneyin.', 'warning');
        showToast('Fiş tutarı okunamadı, lütfen daha net bir fotoğraf deneyin.', 'warning');
        return;
    }

    const titleEl = document.getElementById('expense-title');
    const amountEl = document.getElementById('expense-amount');
    const currencyEl = document.getElementById('expense-currency');
    const categoryEl = document.getElementById('expense-category-id');
    const dateEl = document.getElementById('expense-date');

    if (titleEl && data.title) titleEl.value = data.title;
    if (amountEl && typeof data.amount === 'number' && data.amount > 0) {
        amountEl.value = data.amount.toFixed(2);
    }
    if (currencyEl && data.currency && RECEIPT_ALLOWED_CURRENCIES.has(data.currency)) {
        currencyEl.value = data.currency;
    }
    if (dateEl && data.date && /^\d{4}-\d{2}-\d{2}$/.test(data.date)) {
        dateEl.value = data.date;
    }
    if (categoryEl && data.category && Array.isArray(state.categoriesList)) {
        const lower = data.category.toLocaleLowerCase('tr-TR');
        const matched = state.categoriesList.find(c => c.name.toLocaleLowerCase('tr-TR') === lower)
            || state.categoriesList.find(c => {
                const cl = c.name.toLocaleLowerCase('tr-TR');
                return cl.includes(lower) || lower.includes(cl);
            });
        if (matched) categoryEl.value = matched.id;
    }

    const summaryParts = ['Fiş okundu — alanlar dolduruldu, kontrol edip Kaydet\'e basın.'];
    if (data.items_summary) summaryParts.push(`Özet: ${data.items_summary}`);
    if (quota && typeof quota.remaining === 'number' && typeof quota.limit === 'number' && !state.isAdmin) {
        summaryParts.push(`Kalan aylık Pro kota: ${quota.remaining}/${quota.limit}`);
    }

    setReceiptStatus(summaryParts.join(' · '), 'success');
    triggerHaptic('success');
    showToast('Fiş bilgileri otomatik dolduruldu!', 'success');
}

async function handleReceiptFileSelected(file) {
    if (!file) return;

    const upgradeBanner = document.getElementById('expense-pro-upgrade-banner');
    const camBtn = document.getElementById('btn-expense-scan-camera');
    const galBtn = document.getElementById('btn-expense-scan-gallery');
    if (upgradeBanner) upgradeBanner.classList.add('hidden');

    if (!db.hasInternet()) {
        setReceiptStatus('Fiş tarama için aktif internet bağlantısı gereklidir.', 'warning');
        showToast('İnternet bağlantısı olmadan AI fiş tarama çalışmaz.', 'warning');
        return;
    }

    const proActive = isActiveProOrAdmin();
    const ownKey = (config.geminiApiKey || '').trim();

    if (!proActive && !ownKey) {
        showProUpgradeBanner(
            'Ücretsiz Pakette API Anahtarı Gerekli',
            'Ücretsiz pakette fiş/fatura tarama yalnızca kendi Mobi AI (Gemini) API anahtarınızla çalışır. Anahtar veya kota sınırıyla uğraşmadan tek tıkla taramak için TravellerMobi Pro\'ya geçebilirsiniz.'
        );
        return;
    }

    if (camBtn) camBtn.disabled = true;
    if (galBtn) galBtn.disabled = true;
    setReceiptStatus('Fiş sıkıştırılıyor ve yapay zeka ile okunuyor...', 'loading');

    try {
        // Compress & strip EXIF metadata locally before sending
        const compressed = await compressImage(file, 1280, 0.82, false);
        const { imageBase64, mimeType } = await fileToBase64Payload(compressed);
        const categoryNames = (state.categoriesList || []).map(c => c.name).filter(Boolean);

        if (proActive) {
            try {
                const res = await db.scanReceiptServer({
                    imageBase64,
                    mimeType,
                    categories: categoryNames
                });
                applyReceiptDataToForm(res.data, res.quota || null);
                return;
            } catch (serverErr) {
                // Graceful fallback to own key if Vercel GEMINI_API_KEY is not yet configured
                if (serverErr?.errorCode === 'SERVER_KEY_NOT_CONFIGURED' && ownKey) {
                    const fallbackData = await scanReceiptWithOwnGeminiKey({ imageBase64, mimeType, categoryNames });
                    applyReceiptDataToForm(fallbackData, null);
                    showToast('Sunucu anahtarı henüz tanımlı değil; cihazdaki API anahtarınızla tarandı.', 'info');
                    return;
                }
                if (serverErr?.errorCode === 'PRO_REQUIRED') {
                    setReceiptStatus('', 'info');
                    showProUpgradeBanner(
                        'TravellerMobi Pro Gereklidir',
                        serverErr.message || 'Sunucu destekli fiş tarama TravellerMobi Pro paketine özeldir.'
                    );
                    return;
                }
                throw serverErr;
            }
        }

        // Free tier: scan via user's own Gemini API key
        try {
            const extracted = await scanReceiptWithOwnGeminiKey({
                imageBase64,
                mimeType,
                categoryNames
            });
            applyReceiptDataToForm(extracted, null);
        } catch (freeErr) {
            setReceiptStatus('', 'info');
            triggerHaptic('warning');
            if (freeErr?.reason === 'QUOTA_EXCEEDED') {
                showProUpgradeBanner(
                    'Ücretsiz API Kotanız Doldu — Pro\'ya Geçin',
                    'Kendi Gemini API anahtarınız ücretsiz kullanım limitine ulaştı. Kota veya anahtar hatası yaşamadan, sunucu destekli yapay zeka ile anında fiş taramak için TravellerMobi Pro\'ya yükseltebilirsiniz.'
                );
            } else if (freeErr?.reason === 'INVALID_KEY') {
                showProUpgradeBanner(
                    'Kendi API Anahtarınız Geçersiz veya Yetkisiz',
                    `Ayarlar\'daki Mobi AI anahtarınız reddedildi (${freeErr.message}). Anahtar kurulumuyla uğraşmadan tek tıkla fiş taramak için TravellerMobi Pro\'ya geçebilir veya anahtarınızı güncelleyebilirsiniz.`
                );
            } else {
                showProUpgradeBanner(
                    'Kendi API Anahtarınızla Tarama Başarısız Oldu',
                    `Ücretsiz katman API çağrısı hata verdi (${freeErr?.message || 'bağlantı/model hatası'}). Kesintisiz ve sunucu destekli AI fiş tarama deneyimi için TravellerMobi Pro\'ya geçebilirsiniz.`
                );
            }
        }
    } catch (err) {
        setReceiptStatus(err?.message || 'Fiş taranırken bir hata oluştu.', 'danger');
        showToast(err?.message || 'Fiş tarama hatası', 'danger');
    } finally {
        if (camBtn) camBtn.disabled = false;
        if (galBtn) galBtn.disabled = false;
        const camInput = document.getElementById('expense-receipt-camera-input');
        const galInput = document.getElementById('expense-receipt-gallery-input');
        if (camInput) camInput.value = '';
        if (galInput) galInput.value = '';
    }
}

function expenseAmountInBase(exp, baseCur) {
    const amt = Number(exp?.amount) || 0;
    if (!exp || exp.currency === baseCur) return amt;
    if (typeof exp.fx_rate === 'number' && exp.fx_rate > 0 && exp.fx_base_currency === baseCur) {
        return amt * exp.fx_rate;
    }
    return convertCurrency(amt, exp.currency, baseCur);
}

function findSplitAmountInput(root, memberName) {
    return Array.from(root.querySelectorAll('.expense-split-amount'))
        .find(el => el.dataset.member === memberName) || null;
}

export async function loadExpensesData() {
    state.tripsList = await db.getTrips();
    state.categoriesList = await db.getCategories();

    const hasValidTrip = state.tripsList.some(t => t.id === state.activeTripId);
    if (!hasValidTrip) {
        state.activeTripId = state.tripsList.length > 0 ? state.tripsList[0].id : null;
    }
    
    const filterSelect = document.getElementById('expense-trip-filter');
    const modalSelect = document.getElementById('expense-trip-id');
    const categoryFilterSelect = document.getElementById('expense-category-filter');
    const expenseCategorySelect = document.getElementById('expense-category-id');

    const tripOptions = state.tripsList.map(t => `<option value="${t.id}" ${t.id === state.activeTripId ? 'selected' : ''}>${escapeHtml(t.name)}</option>`).join('');
    
    if (filterSelect) filterSelect.innerHTML = '<option value="">Seyahat Seçin...</option>' + tripOptions;
    if (modalSelect) modalSelect.innerHTML = tripOptions;

    // Fill dynamic categories filter
    if (categoryFilterSelect) {
        categoryFilterSelect.innerHTML = '<option value="">Tüm Kategoriler</option>' + 
            state.categoriesList.map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');
    }

    // Fill dynamic categories input in form
    if (expenseCategorySelect) {
        expenseCategorySelect.innerHTML = state.categoriesList.map(c => 
            `<option value="${c.id}">${escapeHtml(c.name)}</option>`
        ).join('');
    }

    if (state.activeTripId) {
        state.expensesList = await db.getExpenses(state.activeTripId);
    } else {
        state.expensesList = [];
    }
    
    renderExpenses();
}

export function updateExpenseFormParticipants(tripId, selectedPaidBy = null, selectedSplitWith = null) {
    const trip = state.tripsList.find(t => t.id === tripId);
    const userEmail = state.activeUser ? state.activeUser.email : 'Oturum Sahibi';
    const participants = (trip && trip.participants && Array.isArray(trip.participants) && trip.participants.length > 0) 
        ? trip.participants 
        : [userEmail];

    const paidBySelect = document.getElementById('expense-paid-by');
    const splitContainer = document.getElementById('expense-split-container');
    const splitTypeSelect = document.getElementById('expense-split-type');

    if (paidBySelect) {
        paidBySelect.innerHTML = participants.map(p => `
            <option value="${escapeHtml(p)}" ${selectedPaidBy === p ? 'selected' : ''}>${escapeHtml(p)}</option>
        `).join('');
    }

    // Determine if custom split is loaded based on selectedSplitWith contents
    let isCustom = false;
    const customAmounts = {};
    if (selectedSplitWith && Array.isArray(selectedSplitWith)) {
        selectedSplitWith.forEach(item => {
            if (item.includes(':')) {
                isCustom = true;
                const [name, amt] = item.split(':');
                customAmounts[name] = parseFloat(amt) || 0;
            }
        });
    }

    if (splitTypeSelect) {
        splitTypeSelect.value = isCustom ? 'custom' : 'equal';
    }

    const renderSplitMembers = () => {
        const type = splitTypeSelect ? splitTypeSelect.value : 'equal';
        if (splitContainer) {
            splitContainer.innerHTML = participants.map(p => {
                let isChecked = true;
                let val = '';
                
                if (isCustom) {
                    isChecked = customAmounts[p] !== undefined;
                    val = isChecked ? customAmounts[p] : '';
                } else if (selectedSplitWith && Array.isArray(selectedSplitWith)) {
                    isChecked = selectedSplitWith.includes(p);
                }

                if (type === 'custom') {
                    return `
                        <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; width:100%; padding: 4px 0;">
                            <label style="display:flex; align-items:center; gap:8px; color:var(--text-color); cursor:pointer;">
                                <input type="checkbox" class="expense-split-member" value="${escapeHtml(p)}" ${isChecked ? 'checked' : ''} style="width:16px; height:16px;">
                                <span>${escapeHtml(p)}</span>
                            </label>
                            <input type="number" step="0.01" class="text-input expense-split-amount" data-member="${escapeHtml(p)}" placeholder="Tutar" value="${val}" style="width:100px; padding: 4px 8px; margin:0;" ${isChecked ? '' : 'disabled'}>
                        </div>
                    `;
                } else {
                    return `
                        <label style="display:flex; align-items:center; gap:8px; color:var(--text-color); cursor:pointer; padding: 4px 0;">
                            <input type="checkbox" class="expense-split-member" value="${escapeHtml(p)}" ${isChecked ? 'checked' : ''} style="width:16px; height:16px;">
                            <span>${escapeHtml(p)}</span>
                        </label>
                    `;
                }
            }).join('');

            // Bind checkbox toggles to enable/disable custom amount inputs
            if (type === 'custom') {
                splitContainer.querySelectorAll('.expense-split-member').forEach(cb => {
                    cb.addEventListener('change', () => {
                        const amtInput = findSplitAmountInput(splitContainer, cb.value);
                        if (amtInput) {
                            amtInput.disabled = !cb.checked;
                            if (!cb.checked) amtInput.value = '';
                        }
                    });
                });
            }
        }
    };

    renderSplitMembers();

    // Rebind split type change event once to update UI rendering
    if (splitTypeSelect) {
        splitTypeSelect.onchange = () => {
            renderSplitMembers();
        };
    }
}

export function renderExpenses() {
    const listEl = document.getElementById('expenses-list');
    if (!listEl) return;

    if (!state.activeTripId) {
        listEl.innerHTML = `<tr><td colspan="6" class="text-center text-muted">Lütfen listelemek için üst kısımdan bir seyahat seçin.</td></tr>`;
        return;
    }

    const categoryFilter = document.getElementById('expense-category-filter').value;
    let filtered = state.expensesList;

    if (categoryFilter) {
        filtered = state.expensesList.filter(e => e.category_id === categoryFilter);
    }

    if (filtered.length === 0) {
        listEl.innerHTML = `<tr><td colspan="6" class="text-center text-muted">Kayıtlı harcama bulunamadı.</td></tr>`;
        renderExpenseChart([]);
        return;
    }

    const baseCur = config.defaultCurrency;

    listEl.innerHTML = filtered.map(exp => {
        const amtInBase = expenseAmountInBase(exp, baseCur);
        const fxHint = (typeof exp.fx_rate === 'number' && exp.fx_rate > 0 && exp.fx_base_currency === baseCur && exp.currency !== baseCur)
            ? ` title="İşlem kuru sabitlendi: 1 ${escapeHtml(exp.currency)} = ${exp.fx_rate.toFixed(4)} ${escapeHtml(baseCur)}"`
            : '';
        const cat = state.categoriesList.find(c => c.id === exp.category_id);
        const catName = cat ? cat.name : (exp.category || 'Diğer');
        const catColor = cat ? cat.color : '#6366f1';
        
        // Handle long category names or subcategories
        const parts = catName.split('/').map(s => s.trim());
        const mainCat = parts[0];
        let catBadgeHtml = '';
        if (parts.length > 1) {
            const subDetail = parts.slice(1).join(' / ');
            catBadgeHtml = `
                <span class="badge badge-category-pill" style="background: ${catColor}20; color: ${catColor}; border: 1px solid ${catColor}40;" title="${escapeHtml(catName)}">
                    ${escapeHtml(mainCat)} <span class="badge-sub-info" title="${escapeHtml(subDetail)}">ℹ️</span>
                </span>
            `;
        } else {
            catBadgeHtml = `
                <span class="badge badge-category-pill" style="background: ${catColor}20; color: ${catColor}; border: 1px solid ${catColor}40;" title="${escapeHtml(catName)}">
                    ${escapeHtml(mainCat)}
                </span>
            `;
        }
        
        return `
            <tr>
                <td>${formatDate(exp.date)}</td>
                <td><strong>${escapeHtml(exp.title)}</strong></td>
                <td>${catBadgeHtml}</td>
                <td>${(Number(exp.amount) || 0).toFixed(2)} ${escapeHtml(exp.currency || baseCur)}</td>
                <td${fxHint}>${amtInBase.toFixed(2)} ${baseCur}</td>
                <td>
                    <div class="table-actions" style="display: flex; gap: 6px; align-items: center;">
                        <button class="btn-icon-sm btn-edit-expense" data-id="${exp.id}" title="Düzenle">
                             <i data-lucide="edit-2"></i>
                        </button>
                        <button class="btn-icon-sm btn-delete-expense" data-id="${exp.id}" title="Sil">
                             <i data-lucide="trash-2"></i>
                        </button>
                    </div>
                </td>
            </tr>
        `;
    }).join('');

    // Attach listeners
    document.querySelectorAll('.btn-edit-expense').forEach(btn => {
        btn.addEventListener('click', () => {
            const id = btn.getAttribute('data-id');
            const exp = state.expensesList.find(x => x.id === id);
            if (exp) {
                document.getElementById('expense-id').value = exp.id;
                document.getElementById('expense-trip-id').value = exp.trip_id;
                document.getElementById('expense-title').value = exp.title;
                document.getElementById('expense-amount').value = exp.amount;
                document.getElementById('expense-currency').value = exp.currency;
                
                const selectCat = document.getElementById('expense-category-id');
                if (selectCat) selectCat.value = exp.category_id || '';
                
                document.getElementById('expense-date').value = exp.date;
                
                updateExpenseFormParticipants(exp.trip_id, exp.paid_by, exp.split_with);
                
                document.getElementById('expense-modal-title').textContent = 'Masrafı Düzenle';
                resetReceiptScannerUI();
                document.getElementById('expense-modal').classList.remove('hidden');
            }
        });
    });

    document.querySelectorAll('.btn-delete-expense').forEach(btn => {
        btn.addEventListener('click', async () => {
            if (btn.disabled) return;
            const id = btn.getAttribute('data-id');
            if (confirm('Bu harcamayı silmek istediğinize emin misiniz?')) {
                btn.disabled = true;
                try {
                    await db.deleteExpense(id);
                    showToast('Harcama silindi', 'success');
                    await loadExpensesData();
                } catch (err) {
                    btn.disabled = false;
                    showToast('Silme hatası: ' + err.message, 'danger');
                }
            }
        });
    });

    renderExpenseChart(state.expensesList);
    renderBalanceSheet();
    renderExpenseAnalysis();

    if (window.lucide) window.lucide.createIcons();
}

export function renderExpenseChart(expenses) {
    const chartEl = document.getElementById('category-chart');
    if (!chartEl) return;

    if (expenses.length === 0) {
        chartEl.innerHTML = `<p class="text-center text-muted pad-50">Grafik için harcama verisi yok.</p>`;
        return;
    }

    const baseCur = config.defaultCurrency;
    
    // Aggregation
    const totals = {};
    let grandTotal = 0;

    expenses.forEach(e => {
        const amountInBase = expenseAmountInBase(e, baseCur);
        const cat = state.categoriesList.find(c => c.id === e.category_id);
        const catName = cat ? cat.name : (e.category || 'Diğer');
        totals[catName] = (totals[catName] || 0) + amountInBase;
        grandTotal += amountInBase;
    });

    chartEl.innerHTML = Object.keys(totals).map(catName => {
        const catVal = totals[catName];
        const percent = grandTotal > 0 ? (catVal / grandTotal) * 100 : 0;
        const catObj = state.categoriesList.find(c => c.name === catName);
        const barColor = catObj ? catObj.color : '#6366f1';
        
        return `
            <div class="chart-bar-row">
                <div class="chart-bar-label">
                    <span style="display:flex; align-items:center; gap:6px;">
                        <span style="display:inline-block; width:10px; height:10px; border-radius:50%; background-color:${barColor};"></span>
                        ${escapeHtml(catName)}
                    </span>
                    <span>${catVal.toFixed(2)} ${baseCur} (${percent.toFixed(0)}%)</span>
                </div>
                <div class="chart-bar-bg">
                    <div class="chart-bar-fill" style="width: ${percent}%; background-color: ${barColor};"></div>
                </div>
            </div>
        `;
    }).join('');
}

export function initExpensesEvents() {
    const expenseTripFilter = document.getElementById('expense-trip-filter');
    if (expenseTripFilter) {
        expenseTripFilter.addEventListener('change', async (e) => {
            state.activeTripId = e.target.value;
            await loadExpensesData();
        });
    }

    const modalExpTripSelect = document.getElementById('expense-trip-id');
    if (modalExpTripSelect) {
        modalExpTripSelect.addEventListener('change', (e) => {
            updateExpenseFormParticipants(e.target.value);
        });
    }

    const expenseForm = document.getElementById('expense-form');
    if (expenseForm) {
        expenseForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const submitBtn = expenseForm.querySelector('button[type="submit"]');
            if (submitBtn && submitBtn.disabled) return;
            if (submitBtn) submitBtn.disabled = true;

            const expenseId = document.getElementById('expense-id').value;
            const tripId = document.getElementById('expense-trip-id').value;
            const title = document.getElementById('expense-title').value;
            const amount = parseFloat(document.getElementById('expense-amount').value) || 0;
            const currency = document.getElementById('expense-currency').value;
            const category_id = document.getElementById('expense-category-id').value;
            const date = document.getElementById('expense-date').value;
            
            const paid_by = document.getElementById('expense-paid-by').value || null;
            const splitType = document.getElementById('expense-split-type').value;

            let split_with = [];
            if (splitType === 'custom') {
                const membersChecked = Array.from(document.querySelectorAll('.expense-split-member:checked'));
                let totalCustom = 0;
                
                membersChecked.forEach(cb => {
                    const amtInput = findSplitAmountInput(document, cb.value);
                    const val = parseFloat(amtInput ? amtInput.value : 0) || 0;
                    totalCustom += val;
                    split_with.push(`${cb.value}:${val.toFixed(2)}`);
                });

                // Soft check - warn if amounts do not match total amount, but do not prevent save
                if (Math.abs(totalCustom - amount) > 0.05) {
                    showToast(`Uyarı: Girdiğiniz paylar toplamı (${totalCustom.toFixed(2)}), harcama tutarı (${amount.toFixed(2)}) ile tam uyuşmuyor!`, 'warning');
                }
            } else {
                split_with = Array.from(document.querySelectorAll('.expense-split-member:checked')).map(cb => cb.value);
            }

            const cat = state.categoriesList.find(c => c.id === category_id);
            const category = cat ? cat.name : 'Diğer';

            const baseCur = config.defaultCurrency || 'TRY';
            const unitRate = currency === baseCur ? 1 : convertCurrency(1, currency, baseCur);
            const fxMeta = {
                fx_rate: Number.isFinite(unitRate) && unitRate > 0 ? Number(unitRate.toFixed(6)) : null,
                fx_base_currency: baseCur,
                fx_recorded_at: new Date().toISOString()
            };

            try {
                if (expenseId) {
                    const existing = state.expensesList.find(x => x.id === expenseId);
                    const keepExistingFx = existing && existing.currency === currency && typeof existing.fx_rate === 'number' && existing.fx_rate > 0;
                    const updateData = {
                        trip_id: tripId, title, amount, currency, category, category_id, date, paid_by, split_with,
                        ...(keepExistingFx ? {} : fxMeta)
                    };
                    await db.updateExpense(expenseId, updateData);
                    showToast('Harcama güncellendi', 'success');
                } else {
                    await db.createExpense({ trip_id: tripId, title, amount, currency, category, category_id, date, paid_by, split_with, ...fxMeta });
                    showToast('Harcama kaydedildi', 'success');
                }
                
                document.getElementById('expense-modal').classList.add('hidden');
                expenseForm.reset();
                document.getElementById('expense-id').value = '';
                
                state.activeTripId = tripId;
                await loadExpensesData();
            } catch (err) {
                showToast('Hata oluştu: ' + err.message, 'danger');
            } finally {
                if (submitBtn) submitBtn.disabled = false;
            }
        });
    }

    const categoryFilter = document.getElementById('expense-category-filter');
    if (categoryFilter) {
        categoryFilter.addEventListener('change', () => {
            renderExpenses();
        });
    }

    // AI Receipt Scanner events
    const scanCameraBtn = document.getElementById('btn-expense-scan-camera');
    const scanGalleryBtn = document.getElementById('btn-expense-scan-gallery');
    const scanCameraInput = document.getElementById('expense-receipt-camera-input');
    const scanGalleryInput = document.getElementById('expense-receipt-gallery-input');
    const proInfoBtn = document.getElementById('btn-expense-pro-info');
    const gotoAiSettingsBtn = document.getElementById('btn-expense-goto-ai-settings');

    const triggerReceiptPicker = (inputEl) => {
        if (!inputEl) return;
        if (!isActiveProOrAdmin() && !(config.geminiApiKey || '').trim()) {
            showProUpgradeBanner(
                'Ücretsiz Pakette API Anahtarı Gerekli',
                'Ücretsiz pakette fiş/fatura tarama kendi Mobi AI (Gemini) API anahtarınızla sınırlıdır. Anahtar kurmadan tek tıkla taramak için TravellerMobi Pro\'ya geçebilir veya Ayarlar\'dan kendi anahtarınızı ekleyebilirsiniz.'
            );
            return;
        }
        inputEl.click();
    };

    if (scanCameraBtn && scanCameraInput) {
        scanCameraBtn.addEventListener('click', () => triggerReceiptPicker(scanCameraInput));
        scanCameraInput.addEventListener('change', (e) => {
            const file = e.target.files?.[0];
            if (file) handleReceiptFileSelected(file);
        });
    }
    if (scanGalleryBtn && scanGalleryInput) {
        scanGalleryBtn.addEventListener('click', () => triggerReceiptPicker(scanGalleryInput));
        scanGalleryInput.addEventListener('change', (e) => {
            const file = e.target.files?.[0];
            if (file) handleReceiptFileSelected(file);
        });
    }
    if (proInfoBtn) {
        proInfoBtn.addEventListener('click', () => {
            const details = document.getElementById('expense-pro-upgrade-details');
            if (details) {
                details.classList.toggle('hidden');
                proInfoBtn.innerHTML = details.classList.contains('hidden')
                    ? '<i data-lucide="sparkles"></i> Pro Avantajlarını Gör'
                    : '<i data-lucide="chevron-up"></i> Detayı Gizle';
                if (window.lucide) window.lucide.createIcons();
            }
        });
    }
    if (gotoAiSettingsBtn) {
        gotoAiSettingsBtn.addEventListener('click', () => {
            const modal = document.getElementById('expense-modal');
            if (modal) modal.classList.add('hidden');
            window.location.hash = '#settings';
            setTimeout(() => {
                const geminiCard = document.getElementById('settings-gemini-card');
                if (geminiCard) geminiCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
                const keyInput = document.getElementById('settings-gemini-key');
                if (keyInput) keyInput.focus();
            }, 250);
        });
    }

    const tabExpList = document.getElementById('tab-expense-list');
    const tabExpBalance = document.getElementById('tab-expense-balance');
    const tabExpAnalysis = document.getElementById('tab-expense-analysis');
    const expListCont = document.getElementById('expenses-list-container');
    const expBalanceCont = document.getElementById('expenses-balance-container');
    const expAnalysisCont = document.getElementById('expenses-analysis-container');

    if (tabExpList && tabExpBalance && tabExpAnalysis && expListCont && expBalanceCont && expAnalysisCont) {
        tabExpList.addEventListener('click', () => {
            tabExpList.classList.add('active');
            tabExpBalance.classList.remove('active');
            tabExpAnalysis.classList.remove('active');
            expListCont.classList.remove('hidden');
            expBalanceCont.classList.add('hidden');
            expAnalysisCont.classList.add('hidden');
        });
        tabExpBalance.addEventListener('click', () => {
            tabExpBalance.classList.add('active');
            tabExpList.classList.remove('active');
            tabExpAnalysis.classList.remove('active');
            expBalanceCont.classList.remove('hidden');
            expListCont.classList.add('hidden');
            expAnalysisCont.classList.add('hidden');
            renderBalanceSheet();
        });
        tabExpAnalysis.addEventListener('click', () => {
            tabExpAnalysis.classList.add('active');
            tabExpList.classList.remove('active');
            tabExpBalance.classList.remove('active');
            expAnalysisCont.classList.remove('hidden');
            expListCont.classList.add('hidden');
            expBalanceCont.classList.add('hidden');
            renderExpenseAnalysis();
        });
    }
}

export function renderExpenseAnalysis() {
    const summaryGrid = document.getElementById('analysis-summary-grid');
    const participantsList = document.getElementById('analysis-participants-list');
    const categoriesList = document.getElementById('analysis-categories-list');
    const insightsContent = document.getElementById('analysis-insights-content');

    if (!summaryGrid || !participantsList || !categoriesList || !insightsContent) return;

    if (!state.activeTripId || state.expensesList.length === 0) {
        summaryGrid.innerHTML = '';
        participantsList.innerHTML = '<p class="text-muted text-center pad-50">Analiz için harcama verisi bulunmamaktadır.</p>';
        categoriesList.innerHTML = '<p class="text-muted text-center pad-50">Analiz için harcama verisi bulunmamaktadır.</p>';
        insightsContent.innerHTML = '<p class="text-muted text-center pad-50">Analiz için seyahat ve harcama kaydı ekleyin.</p>';
        return;
    }

    const trip = state.tripsList.find(t => t.id === state.activeTripId);
    const baseCur = config.defaultCurrency;

    // 1. Calculate overall sums
    let totalSpent = 0;
    const catTotals = {};
    const catCounts = {};
    const memberPaid = {};
    const memberCatSpent = {}; // { member: { category: amount } }

    state.expensesList.forEach(e => {
        const amountInBase = expenseAmountInBase(e, baseCur);
        totalSpent += amountInBase;

        const cat = state.categoriesList.find(c => c.id === e.category_id);
        const catName = cat ? cat.name : (e.category || 'Diğer');
        catTotals[catName] = (catTotals[catName] || 0) + amountInBase;
        catCounts[catName] = (catCounts[catName] || 0) + 1;

        // Paid by tracker
        const payer = e.paid_by || 'Ortak';
        memberPaid[payer] = (memberPaid[payer] || 0) + amountInBase;

        // Payer category spend tracker
        if (!memberCatSpent[payer]) memberCatSpent[payer] = {};
        memberCatSpent[payer][catName] = (memberCatSpent[payer][catName] || 0) + amountInBase;
    });

    // Determine Top Category
    let topCatName = '-';
    let topCatVal = 0;
    Object.keys(catTotals).forEach(cat => {
        if (catTotals[cat] > topCatVal) {
            topCatVal = catTotals[cat];
            topCatName = cat;
        }
    });

    // Calculate Trip Duration & Daily Average
    let dailyAvgStr = '-';
    if (trip && trip.start_date && trip.end_date) {
        const start = new Date(trip.start_date);
        const end = new Date(trip.end_date);
        const days = Math.max(1, Math.round((end - start) / (1000 * 60 * 60 * 24)) + 1);
        const dailyAvg = totalSpent / days;
        dailyAvgStr = `${dailyAvg.toFixed(2)} ${baseCur}`;
    }

    // Render Summary Cards
    summaryGrid.innerHTML = `
        <div class="metric-card glass">
            <div class="metric-icon expense" style="background: linear-gradient(135deg, #a5b4fc, #6366f1);"><i data-lucide="wallet"></i></div>
            <div class="metric-info">
                <h3>Toplam Harcanan</h3>
                <p class="metric-value">${totalSpent.toFixed(2)} ${baseCur}</p>
                <span class="metric-sub">Tüm katılımcı ödemeleri</span>
            </div>
        </div>
        <div class="metric-card glass">
            <div class="metric-icon trip" style="background: linear-gradient(135deg, #10b981, #059669);"><i data-lucide="calendar"></i></div>
            <div class="metric-info">
                <h3>Günlük Ortalama</h3>
                <p class="metric-value">${dailyAvgStr}</p>
                <span class="metric-sub">Seyahat süresine göre</span>
            </div>
        </div>
        <div class="metric-card glass">
            <div class="metric-icon memory" style="background: linear-gradient(135deg, #f59e0b, #e11d48);"><i data-lucide="award"></i></div>
            <div class="metric-info">
                <h3>En Çok Harcanan</h3>
                <p class="metric-value">${escapeHtml(topCatName)}</p>
                <span class="metric-sub">${topCatVal.toFixed(2)} ${baseCur} (%${totalSpent > 0 ? ((topCatVal/totalSpent)*100).toFixed(0) : 0})</span>
            </div>
        </div>
    `;

    // Render Participant Shares & Habits
    const participants = (trip && trip.participants && Array.isArray(trip.participants) && trip.participants.length > 0)
        ? trip.participants
        : [state.activeUser ? state.activeUser.email : 'Ortak'];

    participantsList.innerHTML = participants.map(p => {
        const paidVal = memberPaid[p] || 0;
        const sharePercent = totalSpent > 0 ? (paidVal / totalSpent) * 100 : 0;
        
        // Find member's top category habit
        let pTopCat = 'Yok';
        let pTopCatVal = 0;
        if (memberCatSpent[p]) {
            Object.keys(memberCatSpent[p]).forEach(cat => {
                if (memberCatSpent[p][cat] > pTopCatVal) {
                    pTopCatVal = memberCatSpent[p][cat];
                    pTopCat = cat;
                }
            });
        }

        return `
            <div class="chart-bar-row" style="margin-bottom: 5px;">
                <div class="chart-bar-label" style="font-weight:600;">
                    <span>👤 ${escapeHtml(p)}</span>
                    <span>${paidVal.toFixed(2)} ${baseCur} (%${sharePercent.toFixed(0)})</span>
                </div>
                <div class="progress-bar-bg" style="height: 12px; border-radius:6px; margin: 4px 0 6px 0;">
                    <div class="progress-bar" style="width: ${sharePercent}%; height:100%; border-radius:6px;"></div>
                </div>
                <span style="font-size:11px; color:var(--text-secondary);">
                    💡 En çok harcadığı kategori: <strong>${escapeHtml(pTopCat)}</strong> (${pTopCatVal.toFixed(2)} ${baseCur})
                </span>
            </div>
        `;
    }).join('');

    // Render Category Habits
    categoriesList.innerHTML = Object.keys(catTotals).map(catName => {
        const catVal = catTotals[catName];
        const count = catCounts[catName] || 0;
        const percent = totalSpent > 0 ? (catVal / totalSpent) * 100 : 0;
        const catObj = state.categoriesList.find(c => c.name === catName);
        const catColor = catObj ? catObj.color : '#6366f1';

        return `
            <div class="chart-bar-row">
                <div class="chart-bar-label">
                    <span><strong>${escapeHtml(catName)}</strong> (${count} İşlem)</span>
                    <span>${catVal.toFixed(2)} ${baseCur} (${percent.toFixed(0)}%)</span>
                </div>
                <div class="progress-bar-bg" style="height: 10px; border-radius:5px; margin-top:4px;">
                    <div class="progress-bar" style="width: ${percent}%; height:100%; background-color: ${catColor}; border-radius:5px;"></div>
                </div>
            </div>
        `;
    }).join('');

    // Generate Smart AI Insights Text
    const insights = [];

    // Insight 1: Budget utilization if budget is defined
    if (trip && trip.budget > 0) {
        const budgetInBase = convertCurrency(trip.budget, trip.currency, baseCur);
        const utilization = (totalSpent / budgetInBase) * 100;
        let alertClass = 'info-alert';
        let alertText = '';

        if (utilization > 100) {
            alertClass = 'info-alert danger';
            alertText = `⚠️ <strong>Bütçe Aşımı!</strong> Seyahat bütçenizi <strong>%${(utilization - 100).toFixed(0)}</strong> oranında aştınız. Harcamaları acilen azaltmanız veya bütçeyi revize etmeniz önerilir.`;
        } else if (utilization > 80) {
            alertClass = 'info-alert warning';
            alertText = `⚠️ <strong>Dikkat!</strong> Belirlediğiniz bütçenin <strong>%${utilization.toFixed(0)}</strong> kadarı tüketildi. Limite çok yakınsınız.`;
        } else {
            alertText = `✅ <strong>Bütçe Dengeli:</strong> Bütçenizin <strong>%${utilization.toFixed(0)}</strong> kadarı kullanıldı. Kalan bütçeniz: <strong>${(budgetInBase - totalSpent).toFixed(2)} ${baseCur}</strong>.`;
        }
        insights.push(`<div class="${alertClass}" style="margin: 0; padding:12px; border-radius:8px; width: 100%; box-sizing: border-box;">${alertText}</div>`);
    }

    // Insight 2: Category distribution insights
    if (topCatName !== '-') {
        const topCatPercent = totalSpent > 0 ? (topCatVal / totalSpent) * 100 : 0;
        let suggestion = '';
        if (topCatName === 'Yemek') {
            suggestion = "Yemek harcamalarınız toplam seyahat masraflarının büyük bir kısmını oluşturuyor. Daha uygun fiyatlı lokal mekanları veya süpermarket alternatiflerini tercih ederek günlük masraflarınızı optimize edebilirsiniz.";
        } else if (topCatName === 'Konaklama') {
            suggestion = "Konaklama seyahatinizin en büyük kalemi. Bir sonraki seyahatinizde erken rezervasyon yaparak veya hostel/daire kiralama opsiyonlarını değerlendirerek ciddi tasarruf sağlayabilirsiniz.";
        } else if (topCatName === 'Ulaşım') {
            suggestion = "Ulaşım harcamalarınız yoğunlukta. Şehir içi ulaşımlarda taksi yerine toplu taşıma kartlarını veya bisiklet/yürüyüş alternatiflerini tercih etmek bütçenizi rahatlatacaktır.";
        } else {
            suggestion = `${escapeHtml(topCatName)} kategorisi en büyük gider kaleminiz durumunda. Bu harcamaların seyahat planınızdaki önceliğini tekrar değerlendirebilirsiniz.`;
        }
        
        insights.push(`
            <div style="display:flex; align-items:flex-start; gap:12px; padding: 12px; border-radius:8px; background: rgba(255,255,255,0.02); border:1px solid var(--border-color); width: 100%; box-sizing: border-box;">
                <span style="font-size:20px; flex-shrink: 0;">💡</span>
                <div>
                    <strong style="display:block; margin-bottom:4px; color:var(--text-primary); font-size: 14px;">En Büyük Gider Kalemi: ${escapeHtml(topCatName)} (%${topCatPercent.toFixed(0)})</strong>
                    <p style="font-size:13px; color:var(--text-secondary); line-height:1.5; margin: 0;">${suggestion}</p>
                </div>
            </div>
        `);
    }

    // Insight 3: Participant equality insight
    if (participants.length > 1) {
        let maxPayer = '';
        let maxPayVal = 0;
        let minPayer = '';
        let minPayVal = Infinity;

        participants.forEach(p => {
            const val = memberPaid[p] || 0;
            if (val > maxPayVal) {
                maxPayVal = val;
                maxPayer = p;
            }
            if (val < minPayVal) {
                minPayVal = val;
                minPayer = p;
            }
        });

        if (maxPayVal - minPayVal > totalSpent * 0.15) {
            insights.push(`
                <div style="display:flex; align-items:flex-start; gap:12px; padding: 12px; border-radius:8px; background: rgba(255,255,255,0.02); border:1px solid var(--border-color); width: 100%; box-sizing: border-box;">
                    <span style="font-size:20px; flex-shrink: 0;">👥</span>
                    <div>
                        <strong style="display:block; margin-bottom:4px; color:var(--text-primary); font-size: 14px;">Harcama Paylaşım Dengesizliği</strong>
                        <p style="font-size:13px; color:var(--text-secondary); line-height:1.5; margin: 0;">
                            Seyahatteki harcamaların çoğunu <strong>${escapeHtml(maxPayer)}</strong> yaptı (${maxPayVal.toFixed(2)} ${baseCur}), en az ödemeyi ise <strong>${escapeHtml(minPayer)}</strong> yaptı (${minPayVal.toFixed(2)} ${baseCur}). 
                            Grup içi dengenin sağlanması adına seyahat sonrasında Rota Bilançosu sekmesindeki ödeme planını uygulayabilirsiniz.
                        </p>
                    </div>
                </div>
            `);
        }
    }

    insightsContent.innerHTML = insights.join('');
    if (window.lucide) window.lucide.createIcons();
}

// Helpers
function formatDate(dateString) {
    if (!dateString) return '';
    try {
        const options = { year: 'numeric', month: 'long', day: 'numeric' };
        return new Date(dateString).toLocaleDateString('tr-TR', options);
    } catch {
        return dateString;
    }
}

function getCategoryBadgeClass(category) {
    switch (category) {
        case 'Yemek': return 'badge-food';
        case 'Konaklama': return 'badge-lodge';
        case 'Ulaşım': return 'badge-transport';
        case 'Aktivite': return 'badge-activity';
        case 'Alışveriş': return 'badge-shopping';
        default: return 'badge-other';
    }
}
