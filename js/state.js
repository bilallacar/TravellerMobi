// js/state.js

export const state = {
    activeUser: null,
    userProfile: null,
    isAdmin: false,
    tripsList: [],
    expensesList: [],
    categoriesList: [], // Dinamik kategori listesi
    memoriesList: [],
    placesList: [],
    reservationsList: [],
    activePlaceFilter: 'all', // 'all', 'planned', 'visited', 'hotel', 'museum', 'food'
    selectedPlaceForEdit: null,
    activeTripId: null,
    currentGalleryTab: 'all',
    exchangeRates: {},
    exchangeRatesMeta: { source: 'fallback', updatedAt: null },
    selectedPhotoFile: null,
    tempTripParticipants: [],
    photoBlobUrls: {},
    pendingPhotoLoads: new Set()
};

export const fallbackRates = {
    TRY: 50.31,
    EUR: 0.9035,
    USD: 1.00,
    GBP: 0.755,
    JPY: 159.80
};

export function resetState() {
    Object.values(state.photoBlobUrls || {}).forEach((url) => {
        try {
            if (typeof url === 'string' && url.startsWith('blob:')) {
                URL.revokeObjectURL(url);
            }
        } catch (_) {}
    });
    state.activeUser = null;
    state.userProfile = null;
    state.isAdmin = false;
    state.tripsList = [];
    state.expensesList = [];
    state.categoriesList = [];
    state.memoriesList = [];
    state.placesList = [];
    state.reservationsList = [];
    state.activePlaceFilter = 'all';
    state.selectedPlaceForEdit = null;
    state.activeTripId = null;
    state.currentGalleryTab = 'all';
    state.selectedPhotoFile = null;
    state.tempTripParticipants = [];
    state.photoBlobUrls = {};
    state.pendingPhotoLoads = new Set();
}
