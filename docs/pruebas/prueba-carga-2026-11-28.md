# Reporte de prueba de carga

- Fecha y hora: 28/11/2026, 9:09:52 p. m. PET
- URL probada: https://inpe-gestion-penitenciaria.onrender.com
- Versión de Desarrollo (/health): a0829b0
- Usuario: auditor
- Rol: AUDITOR
- Plan: 20 usuarios simulados, una ronda cada 5 segundos, hasta 2 minutos (24 rondas; 480 solicitudes concurrentes).
- Límite: 240 solicitudes por minuto durante la concurrencia, menor que el límite de 300 por minuto.

## Resultados de concurrencia

| Endpoint | Cantidad | Mínimo | Mediana (p50) | p95 | Máximo | Errores HTTP/red |
|---|---:|---:|---:|---:|---:|---:|
| Fichas (concurrencia) | 240 | 518.0 ms | 1253.6 ms | 2520.8 ms | 4361.4 ms | 0 |
| Indicadores (concurrencia) | 240 | 1348.1 ms | 2037.7 ms | 3728.3 ms | 5974.7 ms | 0 |
| Total concurrente | 480 | 518.0 ms | 1756.4 ms | 3189.5 ms | 5974.7 ms | 0 |

## Panel nacional: cinco consultas secuenciales

- Llamada 1: 2256.6 ms (HTTP 200)
- Llamada 2: 1079.1 ms (HTTP 200)
- Llamada 3: 1063.4 ms (HTTP 200)
- Llamada 4: 1081.3 ms (HTTP 200)
- Llamada 5: 1068.8 ms (HTTP 200)
- Máximo: 2256.6 ms (criterio: menor de 2000 ms)

## Veredictos

- Criterio 1 — 20 usuarios concurrentes, fichas e indicadores: **NO CUMPLE**
- Criterio 2 — panel nacional para 69 establecimientos, máximo menor de 2 s: **NO CUMPLE**

## Limitaciones

- Render gratis usa CPU compartida y puede dormir el servicio; el arranque en frío no se incluye tras el calentamiento.
- La latencia de red desde Lima (~0.24 s por petición) forma parte del tiempo medido.
- La prueba se origina en una sola IP; no representa la distribución de red de usuarios reales.
- Se usa una sesión del rol AUDITOR para todas las solicitudes, por mínimo privilegio.
- No se cambió ni se desactivó el rate limit.

## Cálculo del percentil 95

Se ordenan los tiempos y se toma la posición `ceil(0.95 × n) − 1` usando índice desde cero. Por ejemplo, para 20 tiempos ordenados de 100 a 119 ms, `ceil(0.95 × 20) − 1 = 18`; el p95 es el elemento de índice 18, es decir, 118 ms.
