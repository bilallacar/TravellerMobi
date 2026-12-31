// api/scan-receipt.js - Server-side Gemini Vision receipt/invoice OCR for Pro subscribers & approved admins
// Validates Supabase JWT + active Pro/Admin plan + monthly fair-use quota via Supabase RPC.
// Receipt images are processed in-memory only and NEVER stored on the server.

const DEFAULT_SUPABASE_URL = 'https://pbfriozhmtyspfzgnkkq.supabase.co';
const DEFAULT_SUPABASE_ANON_KEY = 'sb_publishable_cum_MND2ebOFOb2dmVJpnw_f5gDUUHM';
const MAX_IMAGE_BASE64_CHARS = 3_500_000; // ~2.5 MB decoded image
const MONTHLY_PRO_LIMIT = 150;
const RATE_WINDOW_MS = 5 * 60 * 1000; // 5 minutes
const RATE_MAX_REQUESTS = 20;

const ALLOWED_MIME_TYPES = new Set([
    'image/jpeg',
    'image/jpg',
    'image/png',
    'image/webp'
]);

const ALLOWED_CURRENCIES = new Set(['EUR', 'USD', 'TRY', 'GBP', 'JPY']);

const ALLOWED_CORS_ORIGINS = new Set([
    'https://traveller-mobi.vercel.app',
    'capacitor://localhost',
    'ionic://localhost',
    'https://localhost',
    'http://localhost'
]);

const rateBuckets = new Map();

function checkBurstLimit(userId) {
    const now = Date.now();
    const bucket = rateBuckets.get(userId) || [];
    const recent = bucket.filter(ts => now - ts < RATE_WINDOW_MS);
    if (recent.length >= RATE_MAX_REQUESTS) {
        rateBuckets.set(userId, recent);
        return false;
    }
    recent.push(now);
    rateBuckets.set(userId, recent);
    return true;
}

async function callSupabaseRpc(supabaseUrl, supabaseAnonKey, bearerToken, rpcName, args = {}) {
    const res = await fetch(`${supabaseUrl}/rest/v1/rpc/${rpcName}`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            apikey: supabaseAnonKey,
            Authorization: `Bearer ${bearerToken}`
        },
        body: JSON.stringify(args)
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch (_) {}
    return { ok: res.ok, status: res.status, data: json, rawText: text };
}

async function verifySessionAndQuota(bearerToken) {
    if (!bearerToken) {
        return { ok: false, status: 401, errorCode: 'UNAUTHORIZED', error: 'Oturum anahtarı eksik.' };
    }

    const supabaseUrl = (process.env.SUPABASE_URL || DEFAULT_SUPABASE_URL).replace(/\/+$/, '');
    const supabaseAnonKey = process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_KEY || DEFAULT_SUPABASE_ANON_KEY;

    // 1. Verify Supabase JWT
    const userRes = await fetch(`${supabaseUrl}/auth/v1/user`, {
        headers: {
            apikey: supabaseAnonKey,
            Authorization: `Bearer ${bearerToken}`
        }
    });
    if (!userRes.ok) {
        return { ok: false, status: 401, errorCode: 'UNAUTHORIZED', error: 'Geçersiz veya süresi dolmuş oturum.' };
    }
    const user = await userRes.json();
    if (!user?.id) {
        return { ok: false, status: 401, errorCode: 'UNAUTHORIZED', error: 'Kullanıcı doğrulanamadı.' };
    }

    // 2. Check Pro plan & monthly quota via RPC (read-only precheck)
    const rpcRes = await callSupabaseRpc(
        supabaseUrl,
        supabaseAnonKey,
        bearerToken,
        'check_receipt_scan_quota',
        { p_monthly_limit: MONTHLY_PRO_LIMIT }
    );

    if (!rpcRes.ok) {
        const msg = String(rpcRes.data?.message || rpcRes.rawText || '');
        if (/check_receipt_scan_quota|PGRST202/i.test(msg)) {
            // Fallback: check profile directly if v5 migration hasn't been executed yet
            const profileRes = await fetch(
                `${supabaseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(user.id)}&select=id,status,role:roles(name)`,
                {
                    headers: {
                        apikey: supabaseAnonKey,
                        Authorization: `Bearer ${bearerToken}`
                    }
                }
            );
            const rows = profileRes.ok ? await profileRes.json() : [];
            const profile = Array.isArray(rows) ? rows[0] : null;
            if (profile?.status === 'approved' && profile?.role?.name === 'admin') {
                return { ok: true, user, supabaseUrl, supabaseAnonKey, migrationMissing: true, quota: null };
            }
            return {
                ok: false,
                status: 403,
                errorCode: 'PRO_REQUIRED',
                error: 'Sunucu tabanlı AI fiş tarama yalnızca TravellerMobi Pro üyelerine açıktır.'
            };
        }
        return { ok: false, status: 500, errorCode: 'QUOTA_CHECK_FAILED', error: 'Abonelik durumu doğrulanamadı.' };
    }

    const q = rpcRes.data || {};
    if (!q.allowed) {
        if (q.reason === 'pro_required') {
            return {
                ok: false,
                status: 403,
                errorCode: 'PRO_REQUIRED',
                error: 'Sunucu tabanlı sınırsız kurulumsuz AI fiş tarama TravellerMobi Pro paketine özeldir.'
            };
        }
        if (q.reason === 'quota_exceeded') {
            return {
                ok: false,
                status: 429,
                errorCode: 'QUOTA_EXCEEDED',
                error: `Bu ayki ${q.limit || MONTHLY_PRO_LIMIT} fiş tarama kotanız doldu. Kota gelecek ay başında yenilenir.`,
                quota: q
            };
        }
        return {
            ok: false,
            status: 403,
            errorCode: 'FORBIDDEN',
            error: 'Hesabınız bu işlem için yetkili değil.'
        };
    }

    return { ok: true, user, supabaseUrl, supabaseAnonKey, migrationMissing: false, quota: q };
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
        s = lastComma > lastDot
            ? s.replace(/\./g, '').replace(',', '.')
            : s.replace(/,/g, '');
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

function normalizeReceiptResult(raw, categoryNames) {
    const obj = (raw && typeof raw === 'object') ? raw : {};

    let amount = parseFlexibleAmount(obj.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
        amount = null;
    } else {
        amount = Math.round(amount * 100) / 100;
    }

    let currency = String(obj.currency || '').trim().toUpperCase();
    if (currency === 'TL' || currency === '₺') currency = 'TRY';
    if (currency === '€') currency = 'EUR';
    if (currency === '$') currency = 'USD';
    if (currency === '£') currency = 'GBP';
    if (currency === '¥') currency = 'JPY';
    if (!ALLOWED_CURRENCIES.has(currency)) currency = '';

    let date = String(obj.date || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        date = '';
    }

    const merchant = String(obj.merchant || '').trim().slice(0, 80);
    const title = String(obj.title || merchant || '').trim().slice(0, 120);
    const itemsSummary = String(obj.items_summary || '').trim().slice(0, 180);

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

    const confidence = ['high', 'medium', 'low'].includes(String(obj.confidence || '').toLowerCase())
        ? String(obj.confidence).toLowerCase()
        : 'medium';

    return {
        is_receipt: obj.is_receipt !== false,
        title,
        merchant,
        amount,
        currency,
        category,
        date,
        items_summary: itemsSummary,
        confidence
    };
}

async function analyzeReceiptWithGemini({ apiKey, imageBase64, mimeType, categoryNames }) {
    const model = 'gemini-2.5-flash';
    const safeCategories = Array.isArray(categoryNames) && categoryNames.length > 0
        ? categoryNames.slice(0, 20).join(', ')
        : 'Yemek, Konaklama, Ulaşım, Aktivite, Alışveriş, Diğer';

    const prompt = [
        'Sen bir seyahat masraf fişi/faturası ayrıştırma uzmanısın.',
        'Sana verilen fiş, fatura, restoran adisyonu, market makbuzu veya ödeme dekontu görselinden aşağıdaki bilgileri çıkar ve YALNIZCA geçerli bir JSON objesi döndür:',
        '{',
        '  "is_receipt": true,',
        '  "title": "Kısa ve net harcama açıklaması (Türkçe, örn: Restoran Adı - Akşam Yemeği veya Market Alışverişi)",',
        '  "merchant": "İşletme / mekan adı",',
        '  "amount": 125.50,',
        '  "currency": "TRY | EUR | USD | GBP | JPY (fişteki para birimi; listede yoksa boş bırak)",',
        `  "category": "Şu listeden en uygun tek kategori adını birebir seç: ${safeCategories}",`,
        '  "date": "YYYY-MM-DD (fişteki tarih; okunamıyorsa boş string)",',
        '  "items_summary": "Alınan ana kalemlerin 1 kısa satırlık özeti",',
        '  "confidence": "high | medium | low"',
        '}',
        'Kurallar:',
        '- amount mutlaka ödenecek GENEL TOPLAM (TOTAL / TOPLAM / GRAND TOTAL) olmalı, KDV veya ara toplam değil.',
        '- Görsel fiş/fatura/makbuz değilse veya tutar kesinlikle okunamıyorsa is_receipt: false döndür.',
        '- JSON dışında hiçbir metin, açıklama veya markdown ekleme.'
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
        throw err;
    }

    const rawText = payload?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    if (!rawText) {
        throw new Error('Yapay zeka boş yanıt döndürdü.');
    }

    const cleaned = rawText
        .replace(/^```json\s*/i, '')
        .replace(/^```\s*/i, '')
        .replace(/```$/i, '')
        .trim();

    return normalizeReceiptResult(JSON.parse(cleaned), categoryNames);
}

export default async function handler(req, res) {
    const origin = String(req.headers?.origin || '');
    if (ALLOWED_CORS_ORIGINS.has(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    }
    if (req.method === 'OPTIONS') {
        return res.status(204).end();
    }

    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');

    if (req.method !== 'POST') {
        return res.status(405).json({ ok: false, error: 'Method not allowed' });
    }

    try {
        const authHeader = String(req.headers?.authorization || '');
        const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

        const authCheck = await verifySessionAndQuota(token);
        if (!authCheck.ok) {
            return res.status(authCheck.status).json({
                ok: false,
                errorCode: authCheck.errorCode,
                error: authCheck.error,
                quota: authCheck.quota || null
            });
        }

        if (!checkBurstLimit(authCheck.user.id)) {
            return res.status(429).json({
                ok: false,
                errorCode: 'RATE_LIMITED',
                error: 'Çok hızlı istek gönderildi. Lütfen birkaç dakika bekleyip tekrar deneyin.'
            });
        }

        const serverApiKey = (process.env.GEMINI_API_KEY || '').trim();
        if (!serverApiKey) {
            return res.status(503).json({
                ok: false,
                errorCode: 'SERVER_KEY_NOT_CONFIGURED',
                error: 'Sunucuda GEMINI_API_KEY henüz yapılandırılmamış.'
            });
        }

        const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
        const rawBase64 = typeof body.imageBase64 === 'string' ? body.imageBase64.trim() : '';
        const imageBase64 = rawBase64.includes(',') ? rawBase64.split(',').pop().trim() : rawBase64;
        const mimeType = String(body.mimeType || 'image/jpeg').trim().toLowerCase();
        const categories = Array.isArray(body.categories)
            ? body.categories.map(c => String(c || '').trim()).filter(Boolean).slice(0, 20)
            : [];

        if (!imageBase64 || imageBase64.length < 100) {
            return res.status(400).json({ ok: false, errorCode: 'INVALID_IMAGE', error: 'Geçerli bir fiş görseli gönderilmedi.' });
        }
        if (imageBase64.length > MAX_IMAGE_BASE64_CHARS) {
            return res.status(413).json({ ok: false, errorCode: 'IMAGE_TOO_LARGE', error: 'Görsel boyutu çok büyük. Lütfen daha küçük bir fotoğraf seçin.' });
        }
        if (!ALLOWED_MIME_TYPES.has(mimeType)) {
            return res.status(400).json({ ok: false, errorCode: 'UNSUPPORTED_MIME', error: 'Yalnızca JPG, PNG ve WebP görseller desteklenir.' });
        }

        const extracted = await analyzeReceiptWithGemini({
            apiKey: serverApiKey,
            imageBase64,
            mimeType,
            categoryNames: categories
        });

        let latestQuota = authCheck.quota || null;
        if (!authCheck.migrationMissing) {
            const consumeRes = await callSupabaseRpc(
                authCheck.supabaseUrl,
                authCheck.supabaseAnonKey,
                token,
                'consume_receipt_scan_quota',
                { p_monthly_limit: MONTHLY_PRO_LIMIT }
            );
            if (consumeRes.ok && consumeRes.data) {
                latestQuota = consumeRes.data;
            }
        }

        return res.status(200).json({
            ok: true,
            data: extracted,
            quota: latestQuota,
            viaServerKey: true
        });
    } catch (err) {
        return res.status(502).json({
            ok: false,
            errorCode: 'AI_SCAN_FAILED',
            error: err?.message || 'Fiş okunurken sunucu hatası oluştu.'
        });
    }
}
