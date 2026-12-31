// js/modules/journal.js

import { state } from '../state.js';
import * as db from '../../db.js';
import { showToast, compressImage, escapeHtml } from '../utils.js';

export async function loadJournalData() {
    state.tripsList = await db.getTrips();

    const hasValidTrip = state.tripsList.some(t => t.id === state.activeTripId);
    if (!hasValidTrip) {
        state.activeTripId = state.tripsList.length > 0 ? state.tripsList[0].id : null;
    }

    const filterSelect = document.getElementById('journal-trip-filter');
    const modalSelect = document.getElementById('memory-trip-id');

    const tripOptions = state.tripsList.map(t => `<option value="${t.id}" ${t.id === state.activeTripId ? 'selected' : ''}>${escapeHtml(t.name)}</option>`).join('');

    if (filterSelect) filterSelect.innerHTML = '<option value="">Seyahat Seçin...</option>' + tripOptions;
    if (modalSelect) modalSelect.innerHTML = tripOptions;

    if (state.activeTripId) {
        state.memoriesList = await db.getMemories(state.activeTripId);
    } else {
        state.memoriesList = [];
    }

    renderJournal();
}

export function getDisplayPhotoUrl(url) {
    if (!url) return '';
    if (url.startsWith('data:') || url.startsWith('blob:')) {
        return url;
    }

    if (state.photoBlobUrls[url]) {
        return state.photoBlobUrls[url];
    }

    let filePath = url;
    if (url.startsWith('http')) {
        filePath = url.split('/traveller-photos/').pop();
    }

    if (!state.pendingPhotoLoads.has(url)) {
        state.pendingPhotoLoads.add(url);

        db.downloadPhoto(filePath)
            .then(blob => {
                if (blob) {
                    const objectUrl = URL.createObjectURL(blob);
                    state.photoBlobUrls[url] = objectUrl;

                    const hash = window.location.hash || '#dashboard';
                    if (hash === '#journal') {
                        renderJournal();
                    }
                }
                state.pendingPhotoLoads.delete(url);
            })
            .catch(err => {
                console.error("Error loading secure image:", err);
                state.pendingPhotoLoads.delete(url);
            });
    }

    return 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100"><rect width="100" height="100" fill="%23222"/><text x="50%" y="50%" dominant-baseline="middle" text-anchor="middle" fill="%23666" font-family="sans-serif" font-size="8">Yukleniyor...</text></svg>';
}

export function renderJournal() {
    const container = document.getElementById('journal-container');
    if (!container) return;

    if (!state.activeTripId) {
        container.innerHTML = `<div class="text-center text-muted pad-50">Lütfen listelemek için seyahat seçin.</div>`;
        return;
    }

    if (state.memoriesList.length === 0) {
        container.innerHTML = `
            <div class="card glass text-center" style="padding: 40px;">
                <i data-lucide="camera" style="width: 40px; height: 40px; margin-bottom: 12px; color: var(--text-muted);"></i>
                <h3>Henüz Anı Yok</h3>
            </div>
        `;
        if (window.lucide) window.lucide.createIcons();
        return;
    }

    if (state.currentGalleryTab === 'photos') {
        const photosOnly = state.memoriesList.filter(m => m.photo_url);
        if (photosOnly.length === 0) {
            container.innerHTML = `<div class="text-center text-muted pad-50">Seyahate kayıtlı fotoğraf bulunmuyor.</div>`;
            return;
        }

        container.className = "journal-container photos-grid";
        container.innerHTML = photosOnly.map(mem => {
            return `
                <div class="photo-grid-item" data-id="${mem.id}">
                    <button class="btn-delete-memory btn-delete-photo-grid" data-id="${mem.id}" title="Anıyı Sil" style="position: absolute; top: 8px; right: 8px; background: rgba(239, 68, 68, 0.85); color: white; border: none; border-radius: 50%; width: 28px; height: 28px; display: flex; align-items: center; justify-content: center; cursor: pointer; z-index: 10;">
                        X
                    </button>
                    <img src="${getDisplayPhotoUrl(mem.photo_url)}" alt="${escapeHtml(mem.title)}">
                    <div class="photo-caption-overlay">
                        <strong>${escapeHtml(mem.title)}</strong><br>
                        ${formatDate(mem.date)} - ${escapeHtml(mem.location || '')}
                    </div>
                </div>
            `;
        }).join('');

        document.querySelectorAll('.photo-grid-item').forEach(item => {
            item.addEventListener('click', (e) => {
                if (e.target.classList.contains('btn-delete-photo-grid')) return;
                const memId = item.getAttribute('data-id');
                const mem = state.memoriesList.find(m => m.id === memId);
                if (mem) openPhotoLightbox(mem);
            });
        });

    } else {
        container.className = "journal-container";
        container.innerHTML = state.memoriesList.map(mem => {
            const hasImage = !!mem.photo_url;
            return `
                <div class="journal-card ${hasImage ? '' : 'no-image'}">
                    <div class="journal-info-col">
                        <div class="journal-meta">
                            <span>📅 ${formatDate(mem.date)}</span>
                            ${mem.location ? `<span>📍 ${escapeHtml(mem.location)}</span>` : ''}
                        </div>
                        <h2 class="journal-title">${escapeHtml(mem.title)}</h2>
                        <div class="journal-body">
                            <p>${escapeHtml(mem.description || '').replace(/\n/g, '<br>')}</p>
                        </div>
                        <div class="journal-actions" style="display: flex; gap: 8px;">
                            <button class="btn btn-secondary btn-sm btn-edit-memory" data-id="${mem.id}">
                                 Düzenle
                            </button>
                            <button class="btn btn-secondary btn-sm btn-delete-memory" data-id="${mem.id}">
                                 Sil
                            </button>
                        </div>
                    </div>
                    ${hasImage ? `
                        <div class="journal-image-col">
                            <img src="${getDisplayPhotoUrl(mem.photo_url)}" class="journal-img photo-lightbox-trigger" data-id="${mem.id}" alt="${escapeHtml(mem.title)}" title="Büyütmek ve anıyı okumak için tıklayın" style="cursor: pointer;">
                        </div>
                    ` : ''}
                </div>
            `;
        }).join('');

        document.querySelectorAll('.photo-lightbox-trigger').forEach(img => {
            img.addEventListener('click', () => {
                const memId = img.getAttribute('data-id');
                const mem = state.memoriesList.find(m => m.id === memId);
                if (mem) openPhotoLightbox(mem);
            });
        });
    }

    document.querySelectorAll('.btn-edit-memory').forEach(btn => {
        btn.addEventListener('click', () => {
            const id = btn.getAttribute('data-id');
            const mem = state.memoriesList.find(m => m.id === id);
            if (mem) populateMemoryFormForEdit(mem);
        });
    });

    document.querySelectorAll('.btn-delete-memory, .btn-delete-photo-grid').forEach(btn => {
        btn.addEventListener('click', async (e) => {
            e.stopPropagation();
            if (btn.disabled) return;
            const id = btn.getAttribute('data-id');
            if (confirm('Bu anıyı silmek istediğinizden emin misiniz?')) {
                btn.disabled = true;
                try {
                    await db.deleteMemory(id);
                    showToast('Anı silindi', 'success');
                    await loadJournalData();
                } catch (err) {
                    btn.disabled = false;
                    showToast('Silme hatası: ' + err.message, 'danger');
                }
            }
        });
    });

    if (window.lucide) window.lucide.createIcons();
}

export function initJournalEvents() {
    const journalTripFilter = document.getElementById('journal-trip-filter');
    if (journalTripFilter) {
        journalTripFilter.addEventListener('change', async (e) => {
            state.activeTripId = e.target.value;
            await loadJournalData();
        });
    }

    const fileInput = document.getElementById('memory-photo');
    const cameraInput = document.getElementById('memory-photo-camera');
    const photoPlaceholder = document.getElementById('photo-upload-placeholder');
    const previewContainer = document.getElementById('photo-preview-container');
    const previewImg = document.getElementById('photo-preview');
    const removePhotoBtn = document.getElementById('btn-remove-photo');

    const handlePhotoSelection = async (file) => {
        if (!file) return;
        const compressed = await compressImage(file);
        state.selectedPhotoFile = compressed;
        const reader = new FileReader();
        reader.onload = (event) => {
            previewImg.src = event.target.result;
            previewContainer.classList.remove('hidden');
            photoPlaceholder.classList.add('hidden');
        };
        reader.readAsDataURL(compressed);
    };

    if (fileInput && photoPlaceholder && previewContainer && previewImg) {
        fileInput.addEventListener('change', async (e) => {
            await handlePhotoSelection(e.target.files[0]);
        });

        if (cameraInput) {
            cameraInput.addEventListener('change', async (e) => {
                await handlePhotoSelection(e.target.files[0]);
            });
        }

        removePhotoBtn.addEventListener('click', () => {
            state.selectedPhotoFile = null;
            fileInput.value = '';
            if (cameraInput) cameraInput.value = '';
            previewImg.src = '';
            delete previewImg.dataset.originalPhotoUrl;
            previewContainer.classList.add('hidden');
            photoPlaceholder.classList.remove('hidden');
        });
    }

    const memoryForm = document.getElementById('memory-form');
    if (memoryForm) {
        memoryForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const memoryId = document.getElementById('memory-id').value;
            const tripId = document.getElementById('memory-trip-id').value;
            const title = document.getElementById('memory-title').value;
            const description = document.getElementById('memory-desc').value;
            const location = document.getElementById('memory-location').value;
            const date = document.getElementById('memory-date').value;

            const submitBtn = memoryForm.querySelector('button[type="submit"]');
            submitBtn.disabled = true;
            submitBtn.textContent = 'Kaydediliyor...';

            const progressBarContainer = document.getElementById('upload-progress-container');
            const progressBar = document.getElementById('upload-progress-bar');
            const progressText = document.getElementById('upload-progress-text');

            const isPreviewVisible = !previewContainer.classList.contains('hidden');
            const originalUrl = previewImg.dataset.originalPhotoUrl || null;
            const fallbackUrl = previewImg.src.startsWith('http') ? previewImg.src : null;
            const existingPhotoUrl = isPreviewVisible ? (originalUrl || fallbackUrl) : null;

            if (state.selectedPhotoFile && progressBarContainer && progressBar && progressText) {
                progressBarContainer.classList.remove('hidden');
                let progress = 0;
                const progressInterval = setInterval(() => {
                    if (progress < 90) {
                        progress += 10;
                        progressBar.style.width = `${progress}%`;
                        progressText.textContent = `Fotoğraf yükleniyor... %${progress}`;
                    }
                }, 100);

                try {
                    if (memoryId) {
                        await db.updateMemory(memoryId, { trip_id: tripId, title, description, location, date, photo_url: existingPhotoUrl }, state.selectedPhotoFile);
                    } else {
                        await db.createMemory({ trip_id: tripId, title, description, location, date }, state.selectedPhotoFile);
                    }
                    clearInterval(progressInterval);

                    progressBar.style.width = '100%';
                    progressText.textContent = 'Fotoğraf başarıyla yüklendi! %100';

                    setTimeout(() => {
                        showToast(memoryId ? 'Seyahat anısı güncellendi!' : 'Seyahat anısı ve fotoğraf başarıyla kaydedildi!', 'success');
                        closeModal();
                    }, 500);

                } catch (err) {
                    clearInterval(progressInterval);
                    showToast('Yükleme hatası: ' + err.message, 'danger');
                    submitBtn.disabled = false;
                    submitBtn.textContent = 'Kaydet';
                }
            } else {
                try {
                    if (memoryId) {
                        await db.updateMemory(memoryId, { trip_id: tripId, title, description, location, date, photo_url: existingPhotoUrl }, null);
                        showToast('Seyahat anısı güncellendi!', 'success');
                    } else {
                        await db.createMemory({ trip_id: tripId, title, description, location, date }, null);
                        showToast('Seyahat anısı başarıyla kaydedildi!', 'success');
                    }
                    closeModal();
                } catch (err) {
                    showToast('Hata oluştu: ' + err.message, 'danger');
                    submitBtn.disabled = false;
                    submitBtn.textContent = 'Kaydet';
                }
            }

            async function closeModal() {
                if (progressBarContainer) {
                    progressBarContainer.classList.add('hidden');
                    progressBar.style.width = '0%';
                }

                document.getElementById('memory-modal').classList.add('hidden');
                memoryForm.reset();
                document.getElementById('memory-id').value = '';

                state.selectedPhotoFile = null;
                previewImg.src = '';
                delete previewImg.dataset.originalPhotoUrl;
                previewContainer.classList.add('hidden');
                photoPlaceholder.classList.remove('hidden');

                submitBtn.disabled = false;
                submitBtn.textContent = 'Kaydet';

                state.activeTripId = tripId;
                await loadJournalData();
            }
        });
    }

    const tabAll = document.getElementById('tab-all-memories');
    const tabPhotos = document.getElementById('tab-only-photos');
    if (tabAll && tabPhotos) {
        tabAll.addEventListener('click', () => {
            state.currentGalleryTab = 'all';
            tabAll.classList.add('active');
            tabPhotos.classList.remove('active');
            renderJournal();
        });
        tabPhotos.addEventListener('click', () => {
            state.currentGalleryTab = 'photos';
            tabPhotos.classList.add('active');
            tabAll.classList.remove('active');
            renderJournal();
        });
    }

    // Lightbox Modal Controls
    const lightboxModal = document.getElementById('modal-photo-lightbox');
    const btnCloseLightbox = document.getElementById('btn-close-lightbox');
    if (lightboxModal && btnCloseLightbox) {
        btnCloseLightbox.addEventListener('click', () => {
            lightboxModal.classList.add('hidden');
        });

        // Close on clicking backdrop outside card
        lightboxModal.addEventListener('click', (e) => {
            if (e.target === lightboxModal) {
                lightboxModal.classList.add('hidden');
            }
        });

        // Close on Escape key
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && !lightboxModal.classList.contains('hidden')) {
                lightboxModal.classList.add('hidden');
            }
        });
    }
}

export function populateMemoryFormForEdit(mem) {
    if (!mem) return;
    document.getElementById('memory-id').value = mem.id;
    document.getElementById('memory-trip-id').value = mem.trip_id;
    document.getElementById('memory-title').value = mem.title;
    document.getElementById('memory-desc').value = mem.description || '';
    document.getElementById('memory-location').value = mem.location || '';
    document.getElementById('memory-date').value = mem.date;

    const previewImg = document.getElementById('photo-preview');
    const previewContainer = document.getElementById('photo-preview-container');
    const photoPlaceholder = document.getElementById('photo-upload-placeholder');

    if (mem.photo_url) {
        previewImg.dataset.originalPhotoUrl = mem.photo_url;
        previewImg.src = getDisplayPhotoUrl(mem.photo_url);
        previewContainer.classList.remove('hidden');
        photoPlaceholder.classList.add('hidden');
    } else {
        delete previewImg.dataset.originalPhotoUrl;
        previewImg.src = '';
        previewContainer.classList.add('hidden');
        photoPlaceholder.classList.remove('hidden');
    }

    document.getElementById('memory-modal-title').textContent = 'Anıyı Düzenle';
    document.getElementById('memory-modal').classList.remove('hidden');

    state.selectedPhotoFile = null;
    document.getElementById('memory-photo').value = '';
}

export function openPhotoLightbox(mem) {
    if (!mem) return;
    const lightboxModal = document.getElementById('modal-photo-lightbox');
    if (!lightboxModal) return;

    const imgEl = document.getElementById('lightbox-img');
    const titleEl = document.getElementById('lightbox-title');
    const dateEl = document.getElementById('lightbox-date');
    const locEl = document.getElementById('lightbox-location');
    const descEl = document.getElementById('lightbox-desc');
    const btnOpenFull = document.getElementById('btn-lightbox-open-full');
    const btnEdit = document.getElementById('btn-lightbox-edit');

    const photoUrl = mem.photo_url ? getDisplayPhotoUrl(mem.photo_url) : '';
    if (imgEl) {
        imgEl.src = photoUrl;
        imgEl.alt = mem.title || 'Anı Fotoğrafı';
    }

    if (titleEl) titleEl.textContent = mem.title || 'Seyahat Anısı';

    if (dateEl) {
        dateEl.innerHTML = `<i data-lucide="calendar"></i> <span>${formatDate(mem.date)}</span>`;
    }

    if (locEl) {
        if (mem.location) {
            locEl.innerHTML = `<i data-lucide="map-pin"></i> <span>${escapeHtml(mem.location)}</span>`;
            locEl.style.display = 'inline-flex';
        } else {
            locEl.style.display = 'none';
        }
    }

    if (descEl) {
        if (mem.description && mem.description.trim()) {
            const paragraphs = escapeHtml(mem.description)
                .split('\n\n')
                .filter(p => p.trim())
                .map(p => `<p>${p.replace(/\n/g, '<br>')}</p>`)
                .join('');
            descEl.innerHTML = paragraphs;
        } else {
            descEl.innerHTML = '<p class="text-muted" style="font-style: italic;">Bu anı için herhangi bir günlük metni girilmemiş.</p>';
        }
    }

    if (btnOpenFull) {
        btnOpenFull.onclick = () => {
            if (photoUrl) window.open(photoUrl, '_blank');
        };
    }

    if (btnEdit) {
        btnEdit.onclick = () => {
            lightboxModal.classList.add('hidden');
            populateMemoryFormForEdit(mem);
        };
    }

    lightboxModal.classList.remove('hidden');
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
