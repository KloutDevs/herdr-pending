# herdr-pending

[English](README.md) · **Español**

Bandeja de pendientes para [herdr](https://herdr.dev): un panel lateral donde ves lo que tus sesiones de agentes necesitan de ti, y un comando `pending` con el que los agentes anotan, resuelven y borran esos pendientes.

![El panel junto a una sesión de agente](docs/screenshots/panel-context.png)

Todo es local: un archivo JSON en `~/.local/state/herdr-pending/`, compartido por todas tus sesiones. Está escrito en Rust: requiere `cargo` (la primera ejecución compila el binario en `target/release/`, unos 20 s) y herdr ≥ 0.9.

> **Nota:** la interfaz y los mensajes del CLI están en inglés desde la v0.5.0; las palabras de fecha en español (`hoy`, `mañana`, `lunes`…) siguen funcionando. Los agentes ahora reciben «About your pending item #N».

## Instalación

```bash
herdr plugin install KloutDevs/herdr-pending
```

Para que los agentes tengan el comando `pending`, enlázalo a tu `PATH`. Si lo instalaste con el comando anterior, el código queda en el directorio del plugin (`herdr plugin list` muestra la ruta):

```bash
ln -s <ruta-del-plugin>/pending ~/.local/bin/pending
```

No hay que activar nada: con el plugin instalado, el panel lateral (uno por workspace) **aparece solo cuando hay pendientes abiertos** y se va cuando ya no queda ninguno. Si lo quieres apagar del todo (o volver a encenderlo):

```bash
herdr plugin action invoke klout.pending.toggle
```

Mientras está encendido, el panel se mantiene solo:
- `pending add`, `done`, `rm` y `restore` lo muestran u ocultan al instante; si resuelves el último desde el propio panel, se va en el siguiente cambio de pestaña;
- aparece en **cada workspace** que ya existe y en los que crees después (evento `workspace.created`);
- **te sigue al cambiar de pestaña o de workspace**: con los eventos `tab.focused`, `workspace.focused` y `tab.closed` el plugin mueve el panel junto a la pestaña activa (`herdr pane move`). El proceso no se reinicia, así que conserva la pestaña de workspace y la selección que tenías;
- si cierras uno a mano (o cierras la pestaña donde estaba), se repone en el siguiente cambio de pestaña;
- al **reiniciar el servidor de herdr** se vuelve a abrir en todos los workspaces (herdr restaura los paneles de plugin como terminales vacías; el plugin las cierra y abre paneles nuevos);
- el estado se guarda por sesión de herdr, así que las sesiones con nombre tienen el suyo.

Para verlos en cualquier workspace sin dejar un panel fijo, hay una ventana flotante: `herdr plugin action invoke klout.pending.popup` (`q` la cierra).

## Atajos

En `~/.config/herdr/config.toml` (luego `herdr server reload-config`). Ojo: `prefix+p` y `prefix+o` ya los usa herdr (pestaña anterior y notificación), por eso se usan `i` y `u`:

```toml
[[keys.command]]
key = "prefix+i"
type = "plugin_action"
command = "klout.pending.popup"
description = "pendientes (ventana flotante)"

[[keys.command]]
key = "prefix+u"
type = "plugin_action"
command = "klout.pending.jump"
description = "ir al pendiente más importante"
```

## Barra de herdr

Herdr no deja que un plugin dibuje en su barra, pero `ui.tab_bar_right` ejecuta un comando cada pocos segundos y muestra su última línea (solo texto, sin colores). `pending status` imprime algo como `pend 2/16 ▲1` (pendientes de este workspace / total, urgentes):

```toml
[ui]
tab_bar_right = [
  { type = "command", command = "pending status", interval_seconds = 5, timeout_seconds = 2 },
]
```

## El panel

Muestra los pendientes **del workspace donde está**, ordenados por lo que importa: urgentes, vencidos o que vencen hoy, los que bloquean a un agente, los que vencen pronto y el resto. Arriba hay pestañas con los demás workspaces (y `Todos`) para mirar otro sin moverte de donde estás.

| Tecla | Acción |
|---|---|
| `Tab` / `→` · `Shift+Tab` / `←` (`l` `h`) | Siguiente / anterior workspace |
| `1`-`9` · `0` | Ir a la pestaña N · `Todos` |
| `j` `k` / flechas | Mover |
| `Enter` | Ir a la sesión (agente) que lo anotó (cambia de workspace) |
| `r` | Responder: se lo envías al agente y él contesta con **una línea** que aparece bajo el pendiente (no llena su sesión) |
| `d` | Marcar hecho / reabrir |
| `n` | Marcar hecho con una nota para el agente |
| `z` | Posponer hasta mañana 08:00 (otra vez `z` lo recupera) · `Z` muestra/oculta los pospuestos |
| `u` | Deshacer lo último (hecho, quitado o pospuesto) |
| `x` | Quitar (queda en el historial) |
| `a` | Nuevo. Admite `!` al inicio (urgente) y `@fecha` (vencimiento): `!Revisar el PR @mañana` |
| `!` | Alternar urgente en el seleccionado |
| `t` | Ocultar/mostrar hechos |
| `c` | Archivar todos los hechos |
| `v` | Ver historial (`u` recupera el seleccionado) |
| `q` | Salir |

Colores: cada workspace tiene un color fijo (derivado de su nombre) que se usa en su pestaña y en el `●`; `▲` rojo (urgente, con el texto en rosa), `✓` verde (hecho), `⏾` pospuesto; antigüedad gris, naranja si pasa de 2 días; vencimiento rojo (vencido), amarillo (hoy), naranja (mañana), gris azulado (después); `⏸ blocking` magenta; notas en celeste; la respuesta del agente en verde. `stale?` marca lo abierto hace más de 7 días sin fecha (`pending clear --stale` los archiva). Requiere una terminal de 256 colores.

Cuando un agente anota algo casi igual a un pendiente abierto de su mismo workspace, no se crea otro (`--force` lo obliga).

## El comando `pending` (para agentes)

```
pending reply <id> "texto"   # respuesta breve a lo que el usuario contestó desde el panel
pending snooze <id> [fecha]
pending clear --stale        # archiva abiertos sin fecha de más de 7 días
pending status | jump | init # barra de herdr · ir al más importante · revisar la instalación
pending add [--urgent] [--blocking] [--until FECHA] [--force] "texto"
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

> Cuando algo requiera una acción o decisión del usuario, anótalo con `pending add "..."` (una línea, accionable; `--urgent` si bloquea el trabajo, `--blocking` si debes esperar su respuesta). Cuando ya no aplique, quítalo con `pending rm <id>`. Si recibes un mensaje que empieza por «About your pending item #N», contesta solo con `pending reply N "respuesta breve"`.

## Detalles

- Datos: `~/.local/state/herdr-pending/pending.json` (cambia la carpeta con `HERDR_PENDING_DIR`).
- Varias escrituras simultáneas están protegidas con un bloqueo de carpeta (probado con 20 altas en paralelo).
- Quitar: `herdr plugin uninstall klout.pending` (o `unlink` si lo enlazaste) y borra el enlace `pending`.

## Licencia

MIT
