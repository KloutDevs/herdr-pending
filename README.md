# herdr-pending

Bandeja de pendientes para [herdr](https://herdr.dev): un panel lateral donde ves lo que tus sesiones de agentes necesitan de ti, y un comando `pending` con el que los agentes anotan, resuelven y borran esos pendientes.

Todo es local: un archivo JSON en `~/.local/state/herdr-pending/`, compartido por todas tus sesiones. Requiere [Bun](https://bun.sh) y herdr ≥ 0.9.

## Instalación

```bash
herdr plugin install KloutDevs/herdr-pending
```

Para que los agentes tengan el comando `pending`, enlázalo a tu `PATH`. Si lo instalaste con el comando anterior, el código queda en el directorio del plugin (`herdr plugin list` muestra la ruta):

```bash
ln -s <ruta-del-plugin>/pending ~/.local/bin/pending
```

Abrir/cerrar el panel:

```bash
herdr plugin action invoke klout.pending.toggle
```

Atajo opcional, en `~/.config/herdr/config.toml` (luego `herdr server reload-config`):

```toml
[[keys.command]]
key = "prefix+p"
type = "plugin_action"
command = "klout.pending.toggle"
description = "pendientes"
```

## El panel

| Tecla | Acción |
|---|---|
| `j` `k` / flechas | Mover |
| `Enter` | Ir a la sesión (agente) que lo anotó |
| `d` | Marcar hecho / reabrir |
| `n` | Marcar hecho con una nota para el agente |
| `x` | Quitar (queda en el historial) |
| `a` | Nuevo. Admite `!` al inicio (urgente) y `@fecha` (vencimiento): `!Revisar el PR @mañana` |
| `!` | Alternar urgente en el seleccionado |
| `f` | Filtrar por workspace (cada pulsación pasa al siguiente) |
| `h` | Ocultar/mostrar hechos |
| `c` | Archivar todos los hechos |
| `v` | Ver historial (`u` recupera el seleccionado) |
| `q` | Salir |

Los pendientes se agrupan por workspace: cada grupo tiene un banner de color sólido (`Nombre · abiertos · urgentes!`) y una barra `▌` del mismo color a la izquierda de cada pendiente. Los grupos con urgentes van primero y tus propios pendientes (`Míos`) al final.

Colores: marca `○` azul (abierto), `!` rojo (urgente, con el texto en rosa), `✓` verde (hecho, texto atenuado); antigüedad gris, naranja si pasa de 2 días; vencimiento rojo (vencido), amarillo (hoy), naranja (mañana), gris azulado (después); `⏸ bloquea` magenta; las notas en celeste. El color de cada workspace se deriva de su nombre, así que siempre es el mismo. Requiere una terminal de 256 colores.

Los urgentes van arriba dentro de cada grupo; después, por fecha de vencimiento. Se muestra la antigüedad ("hace 3h"), en amarillo si pasa de 2 días, y el vencimiento, en rojo si ya venció. El panel se actualiza solo cuando un agente cambia algo.

## El comando `pending` (para agentes)

```
pending add [--urgent] [--blocking] [--until FECHA] "texto"
pending list [--all|--done|--json] [--ws NOMBRE] [--agent NOMBRE]
pending done <id...> [--note "texto"]
pending reopen <id...>
pending rm <id...>          # quita; queda en el historial
pending clear --done        # archiva los hechos
pending history [--limit N]
pending restore <id...>
```

- `FECHA`: `hoy`, `mañana`, `+3d`, `lunes`…`domingo`, `2026-12-31` o `31/12`. Las fechas se calculan en la zona `America/Managua`; cámbiala con `PENDING_TZ`.
- `--blocking`: el agente queda esperando. Cuando resuelves o descartas el pendiente en el panel, herdr le envía un mensaje (`herdr agent prompt`) con tu nota y puede continuar.
- `pending done 3 --note "usa la opción B"`: la nota la leen los agentes con `pending list --done`.
- Al anotar con el CLI se muestra una notificación de herdr (con sonido si es urgente o bloqueante). Se desactiva con `PENDING_NOTIFY=0`.
- Cada pendiente guarda quién lo anotó (workspace, agente y panel) leyendo el entorno de herdr.

Texto sugerido para las instrucciones de tus agentes:

> Cuando algo requiera una acción o decisión del usuario, anótalo con `pending add "..."` (una línea, accionable; `--urgent` si bloquea el trabajo, `--blocking` si debes esperar su respuesta). Cuando ya no aplique, quítalo con `pending rm <id>`.

## Detalles

- Datos: `~/.local/state/herdr-pending/pending.json` (cambia la carpeta con `HERDR_PENDING_DIR`).
- Varias escrituras simultáneas están protegidas con un bloqueo de carpeta (probado con 20 altas en paralelo).
- Quitar: `herdr plugin uninstall klout.pending` (o `unlink` si lo enlazaste) y borra el enlace `pending`.

## Licencia

MIT
