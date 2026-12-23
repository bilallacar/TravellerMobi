// js/modules/native.js - Progressive Capacitor Native Bridge for iOS & Android
// Safely activates native StatusBar, Haptics, Geolocation, Share, App deep-links & safe-area shell when inside Capacitor.

import { isNativeApp } from '../../config.js';

export function getNativePlatform() {
    if (!isNativeApp()) return 'web';
    try {
        if (window.Capacitor && typeof window.Capacitor.getPlatform === 'function') {
            return window.Capacitor.getPlatform() || 'ios';
        }
    } catch (_) {}
    return /iphone|ipad|ipod/i.test(navigator.userAgent || '') ? 'ios' : 'android';
}

/**
 * Sync iOS / Android native status bar icons & color with app theme
 */
export async function syncNativeStatusBar(theme = 'light') {
    if (!isNativeApp()) return;
    const StatusBar = window.Capacitor?.Plugins?.StatusBar;
    if (!StatusBar) return;
    const isLight = theme === 'light';
    try {
        if (typeof StatusBar.setStyle === 'function') {
            await StatusBar.setStyle({ style: isLight ? 'LIGHT' : 'DARK' });
        }
        if (getNativePlatform() === 'android' && typeof StatusBar.setBackgroundColor === 'function') {
            await StatusBar.setBackgroundColor({ color: isLight ? '#ffffff' : '#121212' });
        }
    } catch (_) {}
}

/**
 * Subtle native haptic feedback (iOS Taptic Engine / Android vibration)
 */
export async function triggerHaptic(type = 'light') {
    if (!isNativeApp()) return;
    const Haptics = window.Capacitor?.Plugins?.Haptics;
    if (!Haptics) return;
    try {
        if ((type === 'success' || type === 'warning' || type === 'error') && typeof Haptics.notification === 'function') {
            const map = { success: 'SUCCESS', warning: 'WARNING', error: 'ERROR' };
            await Haptics.notification({ type: map[type] });
        } else if (typeof Haptics.impact === 'function') {
            const style = type === 'medium' ? 'MEDIUM' : 'LIGHT';
            await Haptics.impact({ style });
        }
    } catch (_) {}
}

/**
 * Native-first Geolocation (requests iOS/Android OS permission cleanly, falls back to Web Geolocation API)
 */
export async function getCurrentPositionNative(options = {}) {
    const opts = { enableHighAccuracy: true, timeout: 10000, maximumAge: 15000, ...options };
    const capGeo = window.Capacitor?.Plugins?.Geolocation;

    if (isNativeApp() && capGeo && typeof capGeo.getCurrentPosition === 'function') {
        try {
            if (typeof capGeo.requestPermissions === 'function') {
                await capGeo.requestPermissions();
            }
        } catch (_) {}
        const pos = await capGeo.getCurrentPosition(opts);
        return {
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            accuracy: pos.coords.accuracy || 15
        };
    }

    if (!navigator.geolocation) {
        throw new Error('Bu cihazda konum servisi desteklenmiyor.');
    }

    return new Promise((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(
            (pos) => resolve({
                lat: pos.coords.latitude,
                lng: pos.coords.longitude,
                accuracy: pos.coords.accuracy || 15
            }),
            (err) => reject(err),
            opts
        );
    });
}

/**
 * Native-first Share Sheet (iOS UIActivityViewController / Android Intent / Web Share API / Clipboard fallback)
 */
export async function shareNative({ title = 'TravellerMobi', text = '', url = '' }) {
    const capShare = window.Capacitor?.Plugins?.Share;
    if (isNativeApp() && capShare && typeof capShare.share === 'function') {
        try {
            await capShare.share({ title, text, url, dialogTitle: title });
            await triggerHaptic('light');
            return { shared: true, method: 'capacitor' };
        } catch (err) {
            // User cancelled share sheet
            if (/cancel/i.test(String(err?.message || ''))) {
                return { shared: false, cancelled: true };
            }
        }
    }

    if (navigator.share) {
        try {
            await navigator.share({ title, text, url });
            return { shared: true, method: 'webshare' };
        } catch (err) {
            if (err?.name === 'AbortError') return { shared: false, cancelled: true };
        }
    }

    if (url && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
        return { shared: true, method: 'clipboard' };
    }

    return { shared: false };
}

/**
 * Initialize Capacitor Native App Shell:
 * - Adds body.native-app & body.native-ios / body.native-android classes
 * - Hides web-only PWA install prompt
 * - Wires deep links (travellermobi:// and Universal Links) into SPA hash routing
 * - Wires Android hardware back button
 */
export function initNativeShell(initialTheme = 'light') {
    if (!isNativeApp()) return;

    const platform = getNativePlatform();
    document.body.classList.add('native-app', `native-${platform}`);

    // Hide web-only PWA install banner inside installed native app
    const pwaBanner = document.getElementById('pwa-install-banner');
    if (pwaBanner) pwaBanner.classList.add('hidden');

    syncNativeStatusBar(initialTheme);

    // Handle incoming Deep Links & Universal Links (e.g. OTP email links or shared route links)
    const CapApp = window.Capacitor?.Plugins?.App;
    if (CapApp && typeof CapApp.addListener === 'function') {
        CapApp.addListener('appUrlOpen', ({ url }) => {
            if (!url) return;
            try {
                const parsed = new URL(url);
                // If custom scheme travellermobi://auth-callback?... or Universal Link
                if (parsed.search || parsed.hash) {
                    const nextUrl = `${window.location.pathname}${parsed.search || ''}${parsed.hash || '#dashboard'}`;
                    window.history.replaceState({}, document.title, nextUrl);
                    window.dispatchEvent(new Event('hashchange'));
                }
            } catch (_) {}
        });

        // Android hardware back button support
        if (platform === 'android') {
            CapApp.addListener('backButton', ({ canGoBack }) => {
                const openModals = Array.from(document.querySelectorAll('.modal:not(.hidden)'));
                if (openModals.length > 0) {
                    const topModal = openModals[openModals.length - 1];
                    if (topModal.id !== 'modal-reset-password') {
                        topModal.classList.add('hidden');
                        return;
                    }
                }
                if (canGoBack) {
                    window.history.back();
                } else if (typeof CapApp.minimizeApp === 'function') {
                    CapApp.minimizeApp();
                }
            });
        }
    }
}
