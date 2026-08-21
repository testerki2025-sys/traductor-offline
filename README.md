# Traductor en español (offline)

## Por qué existe esta herramienta

La cultura y el conocimiento no tienen fronteras, pero sí idiomas. En todos los
ámbitos profesionales, no todos hablan el mismo idioma. Udemy alberga cientos
de miles de cursos, pero la mayoría están en inglés. Esto crea una barrera
importante para millones de personas cuya lengua nativa no es el inglés o que
no lo manejan con fluidez.

Un usuario puede estar pagando por un servicio de formación, pero su avance
será significativamente más limitado si no comprende el idioma en el que se
imparte el curso. Cuando un instructor no incorpora traducción o subtítulos
en español, está excluyendo involuntariamente a una parte importante de su
audiencia.

Hoy la inteligencia artificial permite solucionar en gran medida estas
limitantes. La experiencia de un usuario al adquirir un curso debe ser abarcada
en todos sus aspectos: no basta con acceder al contenido, sino con comprenderlo
y aprovecharlo al máximo. Esta extensión busca ayudar a esas personas,
acortando la brecha idiomática para que el aprendizaje sea más inclusivo y
accesible.

Escucha los cursos de Udemy narrados en español. La herramienta lee los
subtítulos en inglés del reproductor, los traduce y los pronuncia con una voz
sintética, bajando el volumen del audio original mientras habla.

**Todo ocurre en tu equipo.** Los modelos se descargan una sola vez durante la
instalación; a partir de ahí no sale ni entra nada de internet. El servidor solo
escucha en `127.0.0.1`, así que tampoco es accesible desde otras máquinas de tu
red.

## Cómo funciona

```
Udemy (subtítulos en inglés)
      │
      ▼
Extensión de Brave ──► agrupa fragmentos en frases completas
      │
      ▼  http://127.0.0.1:8756
Servidor local ──► Argos Translate (EN→ES) ──► Piper (voz neuronal)
      │
      ▼
Audio en español sincronizado con el vídeo
```

Traducir y sintetizar va a unas **12 veces más rápido que el tiempo real**, así
que la voz se prepara con 45 segundos de adelanto y nunca se queda atrás. Lo ya
traducido queda en caché, por lo que repetir una clase es instantáneo.

## Instalación (una sola vez)

```bash
cd ~/Escritorio/traductoroffline
./instalar.sh
```

Descarga el modelo de traducción y la voz (~2 GB de dependencias de Python,
principalmente PyTorch, que Argos Translate arrastra para dividir frases).

Para usar otra voz:

```bash
VOZ=es_MX-claude-high ./instalar.sh
```

| Voz | Acento | Notas |
|---|---|---|
| `es_ES-davefx-medium` | España, hombre | por defecto |
| `es_ES-sharvard-medium` | España, mujer | |
| `es_MX-claude-high` | México, hombre |
| `es_MX-ald-medium` | México, hombre | |
| `es_AR-daniela-high` | Argentina, mujer | |

### Instalar la extensión en Brave

1. Abre `brave://extensions`.
2. Activa **Modo de desarrollador** (arriba a la derecha).
3. Pulsa **Cargar descomprimida** y elige la carpeta
   `~/Escritorio/traductoroffline/extension`.

## Uso diario

### 1. Arrancar el servidor

```bash
~/Escritorio/traductoroffline/iniciar.sh
```

Verás un mensaje como:

```
Traductor offline escuchando en http://127.0.0.1:8756
Cargando modelos en segundo plano... (consulta /salud)
```

Tarda unos 20 segundos en cargar los modelos. Puedes comprobar si está listo
con:

```bash
curl http://127.0.0.1:8756/salud
```

Cuando devuelva `"listo": true`, el servidor está operativo. **Deja esta
terminal abierta** mientras estudias.

### 2. Abrir una clase en Udemy

1. Abre Brave y ve a [udemy.com](https://www.udemy.com).
2. Entra en cualquier curso y abre una lección con vídeo.
3. **Activa los subtítulos en inglés (CC)** en el reproductor de vídeo. Esto es
   obligatorio: la extensión lee el texto de los subtítulos para traducirlo.
   - Busca el ícono de **CC** o **Subtitles** en la barra del reproductor.
   - Selecciona el idioma **English**.

### 3. Activar la extensión

1. Haz clic en el ícono de la extensión en la barra de herramientas de Brave
   (o busca "Udemy en español" en `brave://extensions`).
2. Se muestra un panel en la esquina inferior derecha con un botón
   **Activar**.
3. Pulsa **Activar** (o usa el atajo de teclado `Alt+T`).

Si todo está correcto, verás el estado cambiar a "Listo: X frases" y la voz
empezará a narrar la traducción cuando el vídeo reproduzca subtítulos en
inglés.

### 4. Ajustar el sonido

El panel tiene tres controles deslizantes:

| Control | Qué hace | Valor por defecto |
|---|---|---|
| **Voz** | Volumen de la voz en español | 100 % |
| **Inglés de fondo** | Volumen del audio original mientras habla la voz | 10 % |
| **Velocidad** | Rapidez de la voz sintetizada | 1.0 |

Los ajustes se guardan automáticamente y persisten entre sesiones.

### 5. Cambiar de lección

Cuando cambias de lección dentro de Udemy (sin recargar la página), la
extensión detecta el cambio y se reinicia sola. No es necesario desactivar y
volver a activar.

### 6. Desactivar

Pulsa **Desactivar** en el panel (o `Alt+T` de nuevo). El audio original
vuelve a su volumen normal.

## Detalles que conviene saber

- **Hacen falta subtítulos.** Si una clase no tiene ninguno, no hay texto que
  traducir. Casi todos los cursos de Udemy llevan subtítulos automáticos.
- **Dos modos.** Si la extensión puede leer la lista completa de subtítulos,
  prepara la voz por adelantado y el resultado va bien sincronizado. Si el
  navegador no le deja acceder a ellos, pasa a leerlos según aparecen en
  pantalla: funciona igual, pero con un segundo de retraso.
- **Si una frase en español no cabe** en el hueco de la original, se acelera
  hasta un 80 % para no pisar la siguiente.
- **Al saltar o pausar** el vídeo, la voz se corta y se recoloca sola.
- **Calidad de la traducción:** es traducción automática, buena para seguir una
  clase técnica, pero comete fallos ocasionales (por ejemplo, traduce "lecture"
  como "conferencia"). El texto en español aparece en el panel por si quieres
  contrastarlo.
- Arranca siempre desactivada: el navegador exige un clic tuyo antes de dejar
  sonar audio.

## Si algo no va

| Síntoma | Qué mirar |
|---|---|
| "Servidor local apagado" | ¿Está corriendo `./iniciar.sh`? Comprueba `curl http://127.0.0.1:8756/salud` |
| "cargando los modelos" | Espera ~20 s tras arrancar el servidor |
| No aparece el panel | Recarga la pestaña de Udemy; solo se inyecta en `www.udemy.com` |
| No dice nada | Activa los subtítulos en inglés (CC) en el reproductor |
| Se oye poco el español | Sube "Voz" y baja "Inglés de fondo" en el panel |

Registro del servidor: se imprime en la terminal donde lo lanzaste. Con
`--verboso` muestra cada petición.

## Aviso legal

Esta herramienta es de **uso personal y educativo**. No almacena, redistribuye
ni descarga contenido de Udemy. La traducción y síntesis de voz se procesan
íntegramente en tu máquina y se descartan al cerrar el servidor.

El código se distribuye únicamente como fuente. No compitas con la plataforma
ni uses esta herramienta para fines comerciales.

Udemy prohíbe el uso de medios automatizados para acceder a su servicio y
cualquier acción que "circumvente" la experiencia del reproductor
([Terms of Use](https://www.udemy.com/terms/)). El usuario es el único
responsable de cumplir con los Términos de Servicio de Udemy al usar esta
herramienta.

## Estructura

```
instalar.sh              instalación única (entorno + modelos)
iniciar.sh               arranca el servidor local
servidor/servidor.py     traducción y voz (HTTP en 127.0.0.1:8756)
servidor/voces/          modelos de voz .onnx
extension/               extensión de Brave (Manifest V3)
pruebas/logica.test.js      agrupado de subtítulos en frases (node)
pruebas/reproduccion.test.js motor de reproducción: sin solapes ni repeticiones
```
