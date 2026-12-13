#!/usr/bin/env python3
"""Servicio local de lectura de documentos (OCR) del ERP.

Escucha solo en 127.0.0.1: el ERP le pasa una imagen y recibe el texto que ve en ella.
No guarda las imágenes ni el texto leído, ni lo escribe en el registro: todo se queda en memoria
mientras dura la petición. Usa los modelos PP-OCRv6 de PaddleOCR en formato ONNX (paquete
rapidocr, que los lleva dentro: no descarga nada), OpenCV para preparar la imagen y leer códigos QR,
y PDFium (pypdfium2) para sacar el texto de las facturas en PDF.

  GET  /salud               -> {"ok": true, "motor": "...", "version": "..."}
  POST /leer?modo=mrz|texto|factura|tarjeta  (cuerpo: la imagen JPEG/PNG/WebP o un PDF)
       -> {"lineas": [{"t": texto, "c": confianza, "b": [x, y, ancho, alto]}], "qr": ["..."], "fuente": "ocr|pdf",
           "giro": 0, "ancho": W, "alto": H, "ms": 123}

Variables: OCR_PORT (8765), OCR_HOST (127.0.0.1), OCR_HILOS (núcleos para el motor; por defecto la mitad).
"""
import json
import os
import re
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

import cv2
import numpy as np

MAX_BYTES = 25 * 1024 * 1024
LADO_MAX = 2000
LADO_MIN = 900

_motor = None
_cerrojo = threading.Lock()
_version = ''


def motor():
    global _motor, _version
    if _motor is None:
        from rapidocr import RapidOCR
        try:
            from importlib.metadata import version
            _version = version('rapidocr')
        except Exception:  # noqa: BLE001
            _version = '?'
        hilos = int(os.environ.get('OCR_HILOS') or max(1, (os.cpu_count() or 2) // 2))
        _motor = RapidOCR(params={'Global.log_level': 'error', 'EngineConfig.onnxruntime.intra_op_num_threads': hilos,
                                  'EngineConfig.onnxruntime.inter_op_num_threads': 1})
    return _motor


def preparar(datos):
    """Decodifica y deja la imagen a un tamaño razonable (ni enorme ni diminuta)."""
    img = cv2.imdecode(np.frombuffer(datos, np.uint8), cv2.IMREAD_COLOR)
    if img is None:
        raise ValueError('No es una imagen válida')
    h, w = img.shape[:2]
    lado = max(h, w)
    if lado > LADO_MAX:
        f = LADO_MAX / lado
        img = cv2.resize(img, (int(w * f), int(h * f)), interpolation=cv2.INTER_AREA)
    elif lado < LADO_MIN:
        f = LADO_MIN / lado
        img = cv2.resize(img, (int(w * f), int(h * f)), interpolation=cv2.INTER_CUBIC)
    return img


def contraste(img):
    """Gris con contraste local (CLAHE): ayuda con fotos oscuras o con reflejos."""
    gris = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    gris = cv2.createCLAHE(clipLimit=2.5, tileGridSize=(8, 8)).apply(gris)
    return cv2.cvtColor(gris, cv2.COLOR_GRAY2BGR)


GIROS = {0: None, 90: cv2.ROTATE_90_CLOCKWISE, 270: cv2.ROTATE_90_COUNTERCLOCKWISE, 180: cv2.ROTATE_180}
MRZ_RE = re.compile(r'[A-Z0-9<]{25,}')


def ocr(img, cls=True):
    with _cerrojo:
        r = motor()(img, use_cls=cls)
    out = []
    for caja, texto, conf in zip(r.boxes if r.boxes is not None else [], r.txts or [], r.scores or []):
        xs = [p[0] for p in caja]
        ys = [p[1] for p in caja]
        # inclinación del renglón (grados, del borde de arriba): con la foto algo girada, sirve para enderezar los renglones
        ang = float(np.degrees(np.arctan2(caja[1][1] - caja[0][1], caja[1][0] - caja[0][0]))) if len(caja) >= 2 else 0.0
        out.append({'t': str(texto), 'c': round(float(conf), 3),
                    'b': [int(min(xs)), int(min(ys)), int(max(xs) - min(xs)), int(max(ys) - min(ys))], 'a': round(ang, 2)})
    out.sort(key=lambda x: (x['b'][1], x['b'][0]))
    return out


def lineas_mrz(lineas):
    return sum(1 for x in lineas if MRZ_RE.search(x['t'].replace(' ', '').upper()) and '<' in x['t'])


def qrs(img):
    """Códigos QR de la imagen (Veri*Factu, TicketBAI…)."""
    out = []
    det = cv2.QRCodeDetector()
    for variante in (img, cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)):
        try:
            ok, textos, _, _ = det.detectAndDecodeMulti(variante)
        except cv2.error:
            ok, textos = False, []
        if ok:
            out += [t for t in textos if t and t not in out]
        if out:
            break
    if not out:  # QR pequeño: se prueba ampliando
        h, w = img.shape[:2]
        if max(h, w) < 2600:
            g = cv2.resize(cv2.cvtColor(img, cv2.COLOR_BGR2GRAY), (w * 2, h * 2), interpolation=cv2.INTER_CUBIC)
            try:
                t, _, _ = det.detectAndDecode(g)
                if t:
                    out.append(t)
            except cv2.error:
                pass
    return out


def barras(img):
    """Códigos de barras (las tarjetas sanitarias suelen llevar el CIP en uno, en Code 128) y QR.
    Con zxing-cpp (Code 128, Code 39, PDF417, DataMatrix, QR…); sin él, el lector de OpenCV (solo EAN/UPC)."""
    out = []
    try:
        import zxingcpp
    except ImportError:
        zxingcpp = None
    gris = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    if zxingcpp is not None:
        for v in (img, gris):
            try:
                out += [r.text for r in zxingcpp.read_barcodes(v) if r.text and r.text not in out]
            except Exception:  # noqa: BLE001 - una imagen rara no debe tumbar la lectura
                pass
            if out:
                break
    else:
        try:
            ok, textos, _, _ = cv2.barcode.BarcodeDetector().detectAndDecodeWithType(gris)
            if ok:
                out += [t for t in textos if t and t not in out]
        except (AttributeError, cv2.error):
            pass
    return out + [t for t in qrs(img) if t not in out]


def leer_pdf(datos):
    """Factura en PDF: su texto (si lo tiene) y la primera página como imagen (para el QR o, si es un escaneo, el OCR)."""
    import pypdfium2 as pdfium
    pdf = pdfium.PdfDocument(datos)
    try:
        lineas = []
        for i in range(min(len(pdf), 3)):
            pag = pdf[i]
            texto = pag.get_textpage().get_text_range()
            alto = pag.get_height()
            for n, linea in enumerate(texto.splitlines()):
                linea = linea.strip()
                if linea:
                    lineas.append({'t': linea, 'c': 1.0, 'b': [0, int(i * alto + n), 0, 0], 'p': i + 1})
        img = pdf[0].render(scale=200 / 72).to_numpy()
        img = cv2.cvtColor(img, cv2.COLOR_RGBA2BGR if img.shape[2] == 4 else cv2.COLOR_RGB2BGR)
        return lineas, img
    finally:
        pdf.close()


def leer(datos, modo):
    if datos[:5] == b'%PDF-':
        lineas, img = leer_pdf(datos)
        codigos = qrs(img)
        if sum(len(x['t']) for x in lineas) >= 40:
            return {'lineas': lineas, 'qr': codigos, 'fuente': 'pdf', 'giro': 0, 'ancho': img.shape[1], 'alto': img.shape[0]}
        datos = cv2.imencode('.png', img)[1].tobytes()  # PDF escaneado: sin texto, se lee como una foto
    base = preparar(datos)
    if modo == 'tarjeta':
        r = leer_imagen(base, 'texto')
        r['codigos'] = barras(base)
        return r
    if modo == 'factura':
        r = leer_imagen(base, 'texto')
        r['qr'] = qrs(base)
        r['fuente'] = 'ocr'
        return r
    return leer_imagen(base, modo)


def texto_derecho(lineas):
    """Cuánto texto horizontal y bien leído hay: una foto girada también se lee, pero con las líneas en vertical."""
    return sum(min(len(x['t']), 30) for x in lineas if x['c'] >= 0.8 and x['b'][2] >= x['b'][3]) / 10


def puntos(lineas, modo):
    """Lo bien leída que está una orientación: líneas MRZ, o texto con confianza alta."""
    if modo == 'mrz':
        return lineas_mrz(lineas)
    return texto_derecho(lineas)


def leer_imagen(base, modo):
    mejor = None
    derecha = None  # en mrz: el giro en que el texto sale derecho (si ahí no hay banda, en otro giro tampoco)
    for variante in (lambda i: i, contraste):
        for giro, rot in GIROS.items():
            if derecha is not None and giro != derecha:
                continue
            img = variante(base if rot is None else cv2.rotate(base, rot))
            # sin enderezar cada línea: así un papel girado o boca abajo puntúa bajo y se prueba otro giro (si no, se lee
            # cada renglón bien pero en orden inverso, y el DNI por delante o la banda «<<<» salen desordenados)
            lineas = ocr(img, cls=False)
            n = puntos(lineas, modo)
            if mejor is None or n > mejor[0]:
                mejor = (n, lineas, giro, img.shape[1], img.shape[0])
            if (modo == 'mrz' and n >= 2) or (modo != 'mrz' and n >= 12):
                return {'lineas': lineas, 'giro': giro, 'ancho': img.shape[1], 'alto': img.shape[0]}
            if modo == 'mrz' and derecha is None and texto_derecho(lineas) >= 12:
                # texto derecho sin banda (p. ej. la cara de delante del DNI): solo queda probar con más contraste
                derecha = giro
                if n == 0:
                    mejor = (n, lineas, giro, img.shape[1], img.shape[0])
                break
        if modo != 'mrz':
            break
    _, lineas, giro, w, h = mejor
    return {'lineas': lineas, 'giro': giro, 'ancho': w, 'alto': h}


class Manejador(BaseHTTPRequestHandler):
    server_version = 'erp-ocr'
    sys_version = ''

    def log_message(self, *a):  # sin registro de peticiones: nunca se apunta nada del documento
        pass

    def responder(self, codigo, obj):
        cuerpo = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self.send_response(codigo)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(cuerpo)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(cuerpo)

    def do_GET(self):
        if urlparse(self.path).path != '/salud':
            return self.responder(404, {'error': 'No existe'})
        try:
            motor()
            self.responder(200, {'ok': True, 'motor': 'rapidocr (PP-OCRv6, ONNX)', 'version': _version})
        except Exception as e:  # noqa: BLE001
            self.responder(500, {'ok': False, 'error': str(e)[:200]})

    def do_POST(self):
        u = urlparse(self.path)
        if u.path != '/leer':
            return self.responder(404, {'error': 'No existe'})
        n = int(self.headers.get('Content-Length') or 0)
        if n <= 0 or n > MAX_BYTES:
            return self.responder(413, {'error': 'Imagen vacía o demasiado grande'})
        datos = self.rfile.read(n)
        modo = (parse_qs(u.query).get('modo') or ['texto'])[0]
        t = time.time()
        try:
            r = leer(datos, modo)
        except ValueError as e:
            return self.responder(400, {'error': str(e)})
        except Exception:  # noqa: BLE001
            return self.responder(500, {'error': 'No se pudo leer la imagen'})
        finally:
            del datos
        r['ms'] = int((time.time() - t) * 1000)
        self.responder(200, r)


def main():
    host = os.environ.get('OCR_HOST', '127.0.0.1')
    port = int(os.environ.get('OCR_PORT', '8765'))
    if len(sys.argv) > 1 and sys.argv[1] == '--probar':  # comprobación del instalador
        motor()
        print('OCR listo:', _version)
        return
    motor()  # carga los modelos al arrancar, no en la primera lectura
    srv = ThreadingHTTPServer((host, port), Manejador)
    print(f'Lectura de documentos escuchando en {host}:{port}', flush=True)
    srv.serve_forever()


if __name__ == '__main__':
    main()
