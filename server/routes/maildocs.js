'use strict';
// Documentos de proveedores llegados por correo que esperan a alguien (el proveedor no estaba en Proveedores).
// Cada uno lo ve quien tiene el buzón (y el super admin): lo da de alta, lo guarda en otro proveedor o lo descarta.
const express = require('express');
const M = require('../maildocs');
const { audit } = require('../audit');

const router = express.Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

router.get('/', wrap(async (req, res) => res.json({ items: await M.pendingFor(req.user), tipos: M.TIPOS })));
router.get('/:id/file', wrap(async (req, res) => {
  const { d, buf } = await M.fileOf(req.user, Number(req.params.id));
  res.set('Content-Type', d.mime).set('Cache-Control', 'private, no-store').set('X-Content-Type-Options', 'nosniff')
    .set('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(d.file_name)}`).send(buf);
}));
router.get('/:id/suppliers', wrap(async (req, res) => res.json({ rows: await M.suppliers(req.user, Number(req.params.id), req.query.q) })));
for (const action of ['create', 'assign', 'discard']) {
  router.post(`/:id/${action}`, wrap(async (req, res) => {
    const r = await M.resolve(req.user, Number(req.params.id), action, req.body || {});
    await audit(req, { entity: 'mail_doc', entityId: Number(req.params.id), action: action === 'discard' ? 'delete' : 'update',
      summary: action === 'discard' ? 'Documento del correo descartado' : `Documento del correo guardado en Proveedores › ${r.nombre}${action === 'create' ? ' (proveedor nuevo)' : ''}` });
    res.json(r);
  }));
}
module.exports = router;
