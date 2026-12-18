"""Bounded, local OCR. Results are proposals; the operator confirms the printed code."""
import json
import sys
from pathlib import Path
import re


def emit(type_, **fields):
    print(json.dumps(dict(type=type_, **fields), ensure_ascii=False), flush=True)


def codes_in(raw):
    text = str(raw).upper().replace('–', '-').replace('—', '-')
    text = re.sub(r'\s*-\s*', '-', text)
    return re.findall(r'(?<![A-ZĐ0-9])([A-ZĐ][A-ZĐ0-9.]*-\d+[A-ZĐ]?)(?![A-ZĐ0-9.-])', text)


def image_regions(image, size=1200, overlap=160):
    """Keep small labels at native resolution, including labels on tile seams."""
    height, width = image.shape[:2]
    for top in range(0, height, size - overlap):
        for left in range(0, width, size - overlap):
            yield left, top, image[top:min(top + size, height), left:min(left + size, width)]


def preprocessing(image, mode):
    import cv2
    if mode == 'original':
        return image
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    gray = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8)).apply(gray)
    if mode == 'binary':
        return cv2.adaptiveThreshold(gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
                                     cv2.THRESH_BINARY, 31, 9)
    return gray


def compact_lot(contour, text_box, point):
    """A long connected yellow street is not a single parcel."""
    import cv2
    import numpy as np
    edges = np.linalg.norm(np.roll(text_box, -1, axis=0) - text_box, axis=1)
    text_height = max(1., float(min(edges)))
    text_width = max(1., float(max(edges)))
    _, (w, h), _ = cv2.minAreaRect(contour)
    if max(w, h) > text_width * 3 or min(w, h) > text_height * 5:
        return False
    m = cv2.moments(contour)
    if not m['m00']:
        return False
    center = (m['m10'] / m['m00'], m['m01'] / m['m00'])
    return float(np.linalg.norm(np.array(center) - point)) <= text_height


_threads_ready = False


def get_reader(models, download, readers):
    """Retain exactly the same model between requests, not OCR results."""
    import torch
    import easyocr
    global _threads_ready
    if not _threads_ready:
        torch.set_num_threads(2)
        torch.set_num_interop_threads(2)
        _threads_ready = True
    key = (str(models.resolve()), download)
    if key not in readers:
        emit('progress', message='Nạp bộ nhận diện chữ cục bộ')
        readers.clear()
        readers[key] = easyocr.Reader(['vi', 'en'], gpu=False, verbose=False,
                                     model_storage_directory=str(models), download_enabled=download)
    return readers[key]


def small_blue_labels(image, reader, known_codes):
    """Read the blue code line separately from black area text on Hạ Long parcels."""
    import cv2
    import numpy as np
    b, g, r = cv2.split(image.astype('int16'))
    mask = ((b-g > 38) & (b-r > 40) & (g < 165)).astype('uint8') * 255
    contours, _ = cv2.findContours(cv2.dilate(mask, np.ones((3, 4), np.uint8)),
                                   cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    for contour in contours:
        center, (w, h), angle = cv2.minAreaRect(contour)
        if w < h:
            w, h, angle = h, w, angle-90
        if not (20 < w < 50 and 6 < h < 17 and 2.1 < w/h < 6.5):
            continue
        theta = np.deg2rad(angle)
        u = np.array([np.cos(theta), np.sin(theta)]) * w/2
        v = np.array([-np.sin(theta), np.cos(theta)]) * h/2
        box = np.float32([center-u-v, center+u-v, center+u+v, center-u+v])
        if (box < 0).any() or (box[:,0] >= image.shape[1]).any() or (box[:,1] >= image.shape[0]).any():
            continue
        width, height = int(w*4), int(h*4)
        transform = cv2.getAffineTransform(box[[0,1,3]], np.float32([[0,0],[width-1,0],[0,height-1]]))
        crop = cv2.warpAffine(gray, transform, (width,height), flags=cv2.INTER_CUBIC)
        crop = cv2.normalize(crop, None, 0, 255, cv2.NORM_MINMAX)
        for upright in (crop, cv2.rotate(crop, cv2.ROTATE_180)):
            items = reader.recognize(upright, allowlist='ABCDEFGHIJKLMNOPQRSTUVWXYZĐ0123456789-.', detail=1)
            if len(items) != 1:
                continue
            _, code, confidence = items[0]
            if code in known_codes and .45 <= confidence < .65:
                enlarged = cv2.resize(upright, None, fx=1.35, fy=1.35, interpolation=cv2.INTER_CUBIC)
                second = reader.recognize(enlarged, allowlist='ABCDEFGHIJKLMNOPQRSTUVWXYZĐ0123456789-.', detail=1)
                if len(second)==1 and second[0][1]==code:
                    confidence=max(confidence,second[0][2])
            if code in known_codes and confidence >= .65:
                yield dict(code=code, raw=code, confidence=round(float(confidence),4),
                           x=center[0], y=center[1], polygon=None, angle=angle, textBox=box.tolist(),
                           positionSource='text', preprocessing='blue-label', ocrVersion=3)
                break


def hai_van_code(raw, known_codes, prefixes):
    if raw in known_codes:
        return raw
    prefix, _, number = raw.rpartition('-')
    if prefix not in prefixes and prefix in {'VUI', 'VMI', 'TKI', 'LVI', 'SVI'}:
        corrected = prefix[:-1] + '1-' + number
        if corrected in known_codes:
            return corrected
    return None


def hai_van_labels(image, reader, known_codes):
    """Hải Vân Bay prints a short code above the area, rotated with the lot."""
    import cv2
    import numpy as np
    from easyocr.recognition import get_text

    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    mask = cv2.dilate((gray < 130).astype('uint8'), np.ones((4, 4), np.uint8))
    # RETR_LIST also finds labels enclosed by the solid black block outlines.
    contours, _ = cv2.findContours(mask, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
    crops = []
    for contour in contours:
        (x, y), (w, h), angle = cv2.minAreaRect(contour)
        if w < h:
            w, h, angle = h, w, angle - 90
        if not (28 < w < 76 and 18 < h < 26 and 1.25 < w / h < 3.6):
            continue
        angle = (angle + 90) % 180 - 90
        # The even dilation kernel shifts both axes by half a pixel.
        x, y = x - .5, y - .5
        box = cv2.boxPoints(((x, y), (w, h), angle))
        if (box < 0).any() or (box[:, 0] >= gray.shape[1]).any() or (box[:, 1] >= gray.shape[0]).any():
            continue
        width, height = round(w * 4), round(h * 4)
        transform = cv2.getRotationMatrix2D((x, y), angle, 4)
        transform[:, 2] += [width / 2 - x, height / 2 - y]
        line = cv2.warpAffine(gray, transform, (width, height // 2 + 1), flags=cv2.INTER_CUBIC)
        crop = cv2.normalize(line, None, 0, 255, cv2.NORM_MINMAX)
        crops.append(((x, y, angle, box), crop))

    ignored = ''.join(set(reader.character) - set('ABCDEFGHIJKLMNOPQRSTUVWXYZĐ0123456789-.'))
    prefixes = {code.rpartition('-')[0] for code in known_codes}

    def recognize(batch):
        return get_text(reader.character, 48, 240, reader.recognizer, reader.converter,
                        batch, ignored, batch_size=16, contrast_ths=0, workers=0)

    for start in range(0, len(crops), 128):
        batch = crops[start:start + 128]
        emit('progress', message=f'Đọc nhãn Hải Vân Bay {start + len(batch)}/{len(crops)}')
        results = recognize(batch)
        retry = []
        for index, (_, raw, confidence) in enumerate(results):
            if .65 <= confidence < .9 and hai_van_code(raw, known_codes, prefixes):
                crop = batch[index][1]
                retry.append((index, cv2.copyMakeBorder(crop, 2, 2, 4, 4, cv2.BORDER_REPLICATE)))
        verified = {index:hai_van_code(raw, known_codes, prefixes)
                    for index, raw, score in (recognize(retry) if retry else []) if score >= .75}
        for index, ((x, y, angle, box), raw, confidence) in enumerate(results):
            code = hai_van_code(raw, known_codes, prefixes)
            if code and (confidence >= .9 or verified.get(index) == code):
                yield dict(code=code, raw=raw, confidence=round(float(confidence), 4),
                           x=x, y=y, polygon=None, angle=angle, textBox=box.tolist(),
                           positionSource='text', preprocessing='hai-van-line', ocrVersion=3)


def run(body=None, readers=None):
    import cv2
    import numpy as np
    download = '--download' in sys.argv
    if body is None:
        body = {} if download else json.load(sys.stdin)
    models = Path(body.get('models', Path(__file__).resolve().parents[1] / '.data/models'))
    models.mkdir(parents=True, exist_ok=True)
    reader = get_reader(models, download, readers if readers is not None else {})
    if download:
        emit('result', candidates=[])
        return
    image = cv2.imread(body['image'])
    if image is None:
        raise ValueError('Không mở được vùng ảnh mặt bằng.')
    height, width = image.shape[:2]
    golden = body.get('project') == 'vinhomes-golden-city'
    known_codes = set(body.get('knownCodes') or [])
    if body.get('project') == 'vinhomes-hai-van-bay' and known_codes:
        quick = list(hai_van_labels(image, reader, known_codes))
        if body.get('quick'):
            emit('result', candidates=quick)
            return
    else:
        quick = []
    # Yellow parcels provide independent geometric evidence for a label's anchor.
    lots = []
    if not golden:
        hsv = cv2.cvtColor(image, cv2.COLOR_BGR2HSV)
        yellow = cv2.inRange(hsv, (15, 40, 150), (45, 255, 255))
        contours, _ = cv2.findContours(yellow, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        lots = [c for c in contours if 300 < cv2.contourArea(c) < width * height * .08]
    results = quick
    passes = [(angle, 'original') for angle in (0, -35, 55)]
    if golden:
        passes = [(angle, body.get('preprocessing', 'contrast')) for angle in (0, 90, -15, 15)]
    if body.get('angles') is not None:
        passes = [(angle, body.get('preprocessing', 'contrast')) for angle in body['angles']]
    for angle, mode in passes:
        emit('progress', message=f'Đọc mã trên ảnh, góc {angle}°')
        matrix = cv2.getRotationMatrix2D((width / 2, height / 2), angle, 1)
        cosine, sine = abs(matrix[0, 0]), abs(matrix[0, 1])
        rw, rh = int(height * sine + width * cosine), int(height * cosine + width * sine)
        matrix[0, 2] += (rw - width) / 2
        matrix[1, 2] += (rh - height) / 2
        rotated = image if angle == 0 else cv2.warpAffine(image, matrix, (rw, rh), borderValue=(255, 255, 255))
        inverse = cv2.invertAffineTransform(matrix)
        labels = []
        regions = image_regions(rotated) if golden else [(0, 0, rotated)]
        for left, top, region in regions:
            if golden:
                emit('progress', message=f'OCR {angle} degrees: x={left}, y={top}')
            found = reader.readtext(preprocessing(region, mode), detail=1, paragraph=False, batch_size=8,
                                 canvas_size=2560, mag_ratio=float(body.get('magnification', 1.8 if golden else 1.0)),
                                 allowlist='ABCDEFGHIJKLMNOPQRSTUVWXYZĐ0123456789-.m²,',
                                 rotation_info=None)
            labels.extend((np.asarray(box) + [left, top], raw, confidence) for box, raw, confidence in found)
        for box, raw, confidence in labels:
            codes = codes_in(raw)
            if len(codes) != 1 or float(confidence) < .25:
                continue
            if known_codes and codes[0] not in known_codes:
                continue
            polygon = cv2.transform(np.array([box], dtype=np.float32), inverse)[0]
            x, y = polygon.mean(axis=0)
            if not (0 <= x < width and 0 <= y < height):
                continue
            matches = [c for c in lots if cv2.pointPolygonTest(c, (float(x), float(y)), False) >= 0]
            lot_polygon = None
            if not golden and len(matches) == 1 and compact_lot(matches[0], polygon, (x, y)):
                contour = matches[0]
                bx, by, bw, bh = cv2.boundingRect(contour)
                if bx <= 1 or by <= 1 or bx + bw >= width - 1 or by + bh >= height - 1:
                    continue
                moments = cv2.moments(contour)
                cx, cy = moments['m10'] / moments['m00'], moments['m01'] / moments['m00']
                if cv2.pointPolygonTest(contour, (float(cx), float(cy)), False) >= 0:
                    x, y = cx, cy
                lot_polygon = cv2.approxPolyDP(contour, 2, True).reshape(-1, 2).tolist()
            item = dict(code=codes[0], raw=raw, confidence=round(float(confidence), 4),
                        x=float(x), y=float(y), polygon=lot_polygon, angle=angle,
                        textBox=polygon.tolist(), positionSource='text' if lot_polygon is None else 'parcel',
                        preprocessing=mode, ocrVersion=3)
            existing = next((p for p in results if p['code'] == item['code'] and
                             (p['x']-x)**2 + (p['y']-y)**2 < 12**2), None)
            if existing:
                if existing['confidence'] < item['confidence']:
                    results.remove(existing)
                else:
                    continue
            results.append(item)
        if body.get('target') and any(p['code'] == body['target'] and p['confidence'] >= .9
                                      and p['polygon'] for p in results):
            emit('progress', message='Đã đọc được mã đích trong ô đất; chuẩn bị ảnh để duyệt')
            break
    if body.get('project') == 'vinhomes-global-gate-ha-long' and known_codes:
        emit('progress', message='Đọc mã in xanh trên từng ô đất')
        for item in small_blue_labels(image, reader, known_codes):
            if not any(other['code'] == item['code'] and
                       (other['x']-item['x'])**2 + (other['y']-item['y'])**2 < 12**2 for other in results):
                results.append(item)
    emit('result', candidates=results)


if __name__ == '__main__':
    if '--serve' in sys.argv:
        readers = {}
        for line in sys.stdin:
            try:
                run(json.loads(line), readers)
            except Exception as exc:
                emit('error', message=str(exc))
        sys.exit(0)
    try:
        run()
    except Exception as exc:
        emit('error', message=str(exc))
        sys.exit(1)
