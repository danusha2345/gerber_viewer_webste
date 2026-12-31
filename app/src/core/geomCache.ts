// Кэш готовой 3D-геометрии в IndexedDB (работает и в воркере): ключ — SHA-256 от текстов
// слоёв и параметров платы. Повторное «Применить» той же платы (или повторная загрузка
// того же архива) отдаёт геометрию мгновенно, минуя плоттинг и булевы операции.
// Любая ошибка (квота, приватный режим, нет IndexedDB) — кэш молча не работает.
import type { BoardGeom } from './boardGeom';

const DB = 'gv-geom-cache';
const STORE = 'geom';
const KEEP = 4; // записей: тяжёлая плата — десятки МБ, диск не раздуваем
const ALGO_VERSION = 7; // Routing-пазы в текстолите, меди и маске; старые результаты без пазов не подходят

type Rec = { key: string; t: number; geom: BoardGeom };

let dbPromise: Promise<IDBDatabase> | null = null;
const openDb = (): Promise<IDBDatabase> => {
  dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      const st = req.result.createObjectStore(STORE, { keyPath: 'key' });
      st.createIndex('t', 't'); // для очистки старых без чтения тяжёлых значений
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => { dbPromise = null; reject(req.error); };
  }).catch((err) => { dbPromise = null; throw err; });
  return dbPromise;
};

/** SHA-256 (hex) от составных частей ключа; null → кэш недоступен */
export async function geomCacheKey(parts: unknown[]): Promise<string | null> {
  try {
    const bytes = new TextEncoder().encode(JSON.stringify([ALGO_VERSION, parts]));
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch { return null; }
}

export async function cacheGet(key: string): Promise<BoardGeom | null> {
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const req = db.transaction(STORE).objectStore(STORE).get(key);
      req.onsuccess = () => resolve((req.result as Rec | undefined)?.geom ?? null);
      req.onerror = () => resolve(null);
    });
  } catch { return null; }
}

/** Разрешается сразу после вызова put(): структурный клон уже сделан, буферы геометрии
 *  можно передавать (transfer) дальше, не дожидаясь записи на диск. */
export async function cachePut(key: string, geom: BoardGeom): Promise<void> {
  try {
    const db = await openDb();
    const tx = db.transaction(STORE, 'readwrite');
    const st = tx.objectStore(STORE);
    st.put({ key, t: Date.now(), geom } satisfies Rec);
    // FIFO-очистка в фоне: ключи по возрастанию t (только ключи, без чтения геометрий)
    const keysReq = st.index('t').getAllKeys();
    keysReq.onsuccess = () => {
      const keys = keysReq.result;
      for (let i = 0; i < keys.length - KEEP; i++) st.delete(keys[i]);
    };
  } catch { /* кэш недоступен — не мешаем работе */ }
}
