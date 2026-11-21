import test from 'node:test';
import assert from 'node:assert/strict';
import { PROJECTS, EXCLUDED_PROJECT_IDS } from '../public/projects.mjs';
import { VhubDriver } from '../lib/driver.mjs';
import { MappingService } from '../lib/mapping.mjs';

test('published project catalog excludes exactly the eight requested projects', () => {
  const included = [
    'vinhomes-global-gate-ha-long', 'vinhomes-ocean-park-3', 'the-parkland-imperia-ocean-city',
    'vinhomes-green-paradise', 'vinhomes-royal-island', 'vinhomes-golden-city',
    'vinhomes-hai-van-bay', 'vinhomes-global-gate', 'vinhomes-wonder-city',
    'happy-home-trang-cat', 'vinhomes-sai-gon-park',
  ];
  assert.deepEqual(Object.keys(PROJECTS), included);
  assert.equal(EXCLUDED_PROJECT_IDS.length, 8);
  const driver = new VhubDriver('unused');
  for (const id of EXCLUDED_PROJECT_IDS) {
    assert.equal(PROJECTS[id], undefined);
    assert.throws(() => driver.setProject(id), /chưa được hỗ trợ/);
  }
  for (const project of Object.values(PROJECTS))
    assert.equal(project.panoramaUrl, `https://vhub.com.vn/du-an/${project.id}/quy-can-360`);
});
test('project scene defaults use real custom source scenes and canonical route slugs', () => {
  const driver = new VhubDriver('unused');
  for (const [id, scene] of [
    ['vinhomes-global-gate-ha-long', 'scene_mb_quy_can_1'],
    ['vinhomes-global-gate', 'scene_mb_quy_can_2'],
    ['happy-home-trang-cat', 'scene_mb_quy_can'],
    ['vinhomes-ocean-park-3', 'scene_mb_quy_can'],
  ]) {
    driver.setProject(id);
    assert.equal(driver.scene, scene);
    assert.equal(driver.url, `https://vhub.com.vn/du-an/${id}/mat-bang-quy-can`);
  }
});
test('360-only projects fail before opening manager or clearing an existing mapping', async () => {
  const driver = new VhubDriver('unused'); driver.setProject('the-parkland-imperia-ocean-city');
  driver.connect = driver.ensureManager = async () => assert.fail('Must not attempt 2D access');
  await assert.rejects(driver.sync(), /chưa có mặt bằng quỹ căn 2D/);
  const mapping = new MappingService('unused');
  mapping.clear = async () => assert.fail('Must preserve existing preview');
  await assert.rejects(mapping.connect('the-parkland-imperia-ocean-city'), /chỉ có 360/);
});
