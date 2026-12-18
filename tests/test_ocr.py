import importlib.util
from pathlib import Path
import unittest
from unittest.mock import Mock, patch

spec = importlib.util.spec_from_file_location('ocr_worker', Path(__file__).resolve().parents[1] / 'scripts/ocr_worker.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class PrintedCodeTests(unittest.TestCase):
    def test_hai_van_corrects_only_an_absent_prefix_and_preserves_the_number(self):
        known = {'VU1-70', 'VU1-72'}
        self.assertEqual(module.hai_van_code('VUI-70', known, {'VU1'}), 'VU1-70')
        self.assertIsNone(module.hai_van_code('VUI-70', known, {'VU1', 'VUI'}))
        self.assertIsNone(module.hai_van_code('VUI-7O', known, {'VU1'}))

    def test_hai_van_line_keeps_only_confident_catalog_codes_inside_block(self):
        import cv2
        import numpy as np
        image = np.full((150, 270, 3), 255, np.uint8)
        cv2.rectangle(image, (5, 5), (265, 145), (0, 0, 0), 3)
        for x in (30, 110, 190):
            cv2.rectangle(image, (x, 50), (x+42, 68), (0, 0, 0), -1)
        reader = Mock(character='VU123-')
        def recognize(*args, **kwargs):
            return [(meta, code, score) for (meta, _), (code, score) in zip(
                args[5], [('VU-12', .96), ('VU-13', .51), ('VU-14', .99)])]
        with patch('easyocr.recognition.get_text', recognize), patch.object(module, 'emit'):
            hits = list(module.hai_van_labels(image, reader, {'VU-12', 'VU-13'}))
        self.assertEqual([hit['code'] for hit in hits], ['VU-12'])
        self.assertAlmostEqual(hits[0]['y'], 59, delta=1)

    def test_reader_is_reused_and_thread_pool_is_initialized_once(self):
        torch, easyocr = Mock(), Mock()
        readers = {}
        previous = module._threads_ready
        try:
            module._threads_ready = False
            with patch.dict('sys.modules', {'torch': torch, 'easyocr': easyocr}), patch.object(module, 'emit'):
                a = module.get_reader(Path('models-a'), False, readers)
                b = module.get_reader(Path('models-a'), False, readers)
                self.assertIs(a, b)
                self.assertEqual(easyocr.Reader.call_count, 1)
                module.get_reader(Path('models-b'), False, readers)
                self.assertEqual(easyocr.Reader.call_count, 2)
                self.assertEqual(len(readers), 1)
                torch.set_num_threads.assert_called_once_with(2)
                torch.set_num_interop_threads.assert_called_once_with(2)
        finally:
            module._threads_ready = previous

    def test_connected_street_cannot_move_a_label_to_its_centroid(self):
        import numpy as np
        street = np.array([[[0, 0]], [[80, 0]], [[80, 600]], [[0, 600]]], dtype=np.int32)
        box = np.array([[10, 30], [70, 30], [70, 40], [10, 40]], dtype=np.float32)
        self.assertFalse(module.compact_lot(street, box, (40, 35)))

    def test_nearby_compact_parcel_is_accepted(self):
        import numpy as np
        parcel = np.array([[[0, 0]], [[80, 0]], [[80, 30]], [[0, 30]]], dtype=np.int32)
        box = np.array([[10, 8], [70, 8], [70, 18], [10, 18]], dtype=np.float32)
        self.assertTrue(module.compact_lot(parcel, box, (40, 13)))

    def test_tiled_ocr_keeps_seam_labels_and_image_coordinates(self):
        import numpy as np
        regions = list(module.image_regions(np.zeros((1300, 1400, 3), dtype=np.uint8)))
        self.assertEqual(len(regions), 4)
        self.assertTrue(any(left == 1040 and top == 1040 for left, top, _ in regions))
        for x, y in [(0, 0), (1199, 1199), (1399, 1299)]:
            self.assertTrue(any(left <= x < left + image.shape[1] and top <= y < top + image.shape[0]
                                for left, top, image in regions))

    def test_preserves_leading_zero(self):
        self.assertEqual(module.codes_in('AS76-09'), ['AS76-09'])

    def test_area_does_not_merge_into_code(self):
        self.assertEqual(module.codes_in('AS76-09\n60.0m²'), ['AS76-09'])

    def test_spaces_around_separator_only(self):
        self.assertEqual(module.codes_in('AS76 - 09'), ['AS76-09'])
        self.assertEqual(module.codes_in('AS 76-09'), [])

    def test_conflicting_labels_remain_separate(self):
        self.assertEqual(module.codes_in('AS76-09 AS76-11'), ['AS76-09', 'AS76-11'])

    def test_no_guessed_digit(self):
        self.assertEqual(module.codes_in('AS76-O9'), [])
        self.assertEqual(module.codes_in('AS7O-09'), ['AS7O-09'])


if __name__ == '__main__':
    unittest.main()
