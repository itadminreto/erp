# Instrucciones para trabajar en este repositorio

- Documentación técnica: `docs/DOCUMENTACION-TECNICA.md`. **Con cada cambio que se sube, actualízala en el mismo commit**:
  añade una línea arriba en «Registro de cambios» (fecha, commit, qué cambia) y corrige las secciones afectadas
  (módulos, tablas, variables de entorno, dependencias, instalación, número de pruebas, lista de producción).
- Responder al usuario en español.
- Pruebas: `npm test` (MariaDB local; usa y borra `erp_test`). Revisar la interfaz con Playwright antes de entregar.
- Paquete de instalación: `bash deploy/crear-paquete.sh` (no dejar el `.tar.gz` dentro del repositorio).
- No cambiar nada antes de la línea `git pull` de `deploy/actualizar.sh` (los servidores ejecutan la versión anterior del script).
