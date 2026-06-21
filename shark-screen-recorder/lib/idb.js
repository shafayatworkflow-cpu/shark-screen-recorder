/*
 * idb.js — minimal IndexedDB key/value store.
 *
 * Why: blobs (recorded video, stitched screenshots) can be tens of MB, which
 * is too big to pass through chrome.runtime messaging or chrome.storage.
 * IndexedDB is shared across all pages of the same extension origin
 * (background SW, offscreen doc, popup, result tabs), so we use it as the
 * hand-off channel: one context writes a Blob under a key, another reads it.
 *
 * Exposes a global `SharkStore` with put/get/del. Loadable via importScripts
 * (service worker) or a normal <script> tag (HTML pages).
 */
(function (global) {
  const DB_NAME = 'shark-store';
  const STORE = 'blobs';

  function open() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function put(key, value) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(value, key);
      tx.oncomplete = () => { db.close(); resolve(key); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    });
  }

  async function get(key) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const r = tx.objectStore(STORE).get(key);
      r.onsuccess = () => { db.close(); resolve(r.result); };
      r.onerror = () => { db.close(); reject(r.error); };
    });
  }

  async function del(key) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(key);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    });
  }

  global.SharkStore = { put, get, del };
})(typeof self !== 'undefined' ? self : this);
