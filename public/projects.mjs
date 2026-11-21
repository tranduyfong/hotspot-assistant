// Catalog checked against VHUB's published tours and scene XML on 2026-11-21.
// Shared by the backend and both local screens.
export const EXCLUDED_PROJECT_IDS = Object.freeze([
  'vinhomes-king-park', 'lumiere-hanoi-seasons-garden', 'happy-home-pho-hien',
  'masteri-grand-coast', 'the-city-on-imperia-ocean-city', 'vinhomes-olympic',
  'vinhomes-the-gallery', 'the-magnolia-private-residences',
]);
const rows = [
  ['vinhomes-global-gate-ha-long', 'Vinhomes Global Gate Hạ Long', 'scene_mb_quy_can_1', ['scene_mb_quy_can', 'scene_mb_quy_can_1', 'scene_mb_quy_can_2']],
  ['vinhomes-ocean-park-3', 'Vinhomes Ocean Park 2-3', 'scene_mb_quy_can'],
  ['the-parkland-imperia-ocean-city', 'The Parkland - Imperia Ocean City', null],
  ['vinhomes-green-paradise', 'Vinhomes Green Paradise', 'scene_mb_quy_can'],
  ['vinhomes-royal-island', 'Vinhomes Royal Island', 'scene_mb_quy_can'],
  ['vinhomes-golden-city', 'Vinhomes Golden City', 'scene_mb_quy_can'],
  ['vinhomes-hai-van-bay', 'Vinhomes Hải Vân Bay', 'scene_mb_quy_can'],
  ['vinhomes-global-gate', 'Vinhomes Global Gate', 'scene_mb_quy_can_2'],
  ['vinhomes-wonder-city', 'Vinhomes Wonder City', 'scene_mb_quy_can'],
  ['happy-home-trang-cat', 'Happy Home Tràng Cát', 'scene_mb_quy_can'],
  ['vinhomes-sai-gon-park', 'Vinhomes Sài Gòn Park', 'scene_mb_quy_can'],
];
export const PROJECTS = Object.freeze(Object.fromEntries(rows
  .filter(([id]) => !EXCLUDED_PROJECT_IDS.includes(id))
  .map(([id, name, flatScene, flatScenes]) => [id, Object.freeze({
    id, name, flatScene, flatScenes: Object.freeze(flatScenes || (flatScene ? [flatScene] : [])),
    panoramaUrl: `https://vhub.com.vn/du-an/${id}/quy-can-360`,
  })])));
