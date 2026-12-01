# O-CLOÜD

Aplicación editorial de armario digital construida con Next.js, React y TypeScript. La interfaz es responsive. Supabase Auth usa sesiones SSR en cookies; la persistencia de perfil requiere aplicar la migración incluida y configurar un proyecto propio.

## Requisitos

- Node.js 20.9 o posterior
- npm

## Desarrollo

```bash
npm install
npm run dev
```

 El archivo original de marca se conserva en `Icon.png`; el frontend ya no carga `public/icon.png`.

## Conectar Supabase

1. Crea un proyecto Supabase y copia `.env.example` a `.env.local`.
2. En el panel de Supabase, copia el Project URL y la Publishable key a `NEXT_PUBLIC_SUPABASE_URL` y `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`. Define `NEXT_PUBLIC_SITE_URL` con `http://localhost:3000` en local y con el dominio de producción al desplegar.
3. Solo en un proyecto Supabase nuevo, ejecuta en orden las migraciones `supabase/migrations/202610220001_initial_schema.sql` y `supabase/migrations/202610220002_enhancements.sql`. Si esas migraciones ya se ejecutaron en tu proyecto, no las vuelvas a ejecutar.
4. En Authentication, permite email y contraseña, activa la confirmación de correo y añade `http://localhost:3000/auth/confirm` y el dominio real con `/auth/confirm` a las URL de redirección permitidas.
5. Reinicia `npm run dev`, crea una cuenta en `/register`, confirma el correo y entra en `/login`.

### Supabase Edge Functions opcionales

La función `garment-assistant` sirve recomendaciones avanzadas con OpenAI. La alternativa gratuita se calcula en JavaScript y no necesita servicios externos. Configura `OPENAI_API_KEY` y `OPENAI_STYLIST_MODEL` únicamente como secretos de Edge Functions si vas a habilitar esa opción. Supabase proporciona a la función la sesión del usuario y aplica RLS; no añadas claves privadas al frontend.

Desde PowerShell, con Supabase CLI instalado, despliega solo la función que mantengas activa:

```powershell
supabase login
supabase link --project-ref <PROJECT_REF>
supabase functions deploy garment-assistant
```

`<PROJECT_REF>` es el ID del proyecto mostrado en Supabase → Project Settings → General. Nunca pegues claves en el chat ni las subas al repositorio.

### Outfits, calendario, clima y estilista

Outfits y asignaciones de calendario usan tablas privadas con RLS. Se permite un solo outfit por día; al asignar otro se reemplaza el anterior. El calendario limita sus consultas a 63 días y las notas a 500 caracteres.

La sugerencia de clima solicita permiso de geolocalización al pulsar el botón, consulta Open-Meteo en el servidor y no guarda las coordenadas. Open-Meteo publica su API estándar con licencia CC BY 4.0; confirma sus requisitos comerciales antes de un lanzamiento de pago. Las recomendaciones se calculan en JavaScript y no necesitan clave de IA. OpenAI es opcional: aunque `OPENAI_API_KEY` exista, no se llama salvo que el usuario marque el consentimiento de posible gasto en esa recomendación. Solo entonces se envían al modelo nombres, categorías, colores y clima, nunca imágenes corporales; el servidor valida los IDs seleccionados y mantiene límite de 20 llamadas cada 24 horas.

FASHN es opcional y solo se invoca mediante su flujo explícito de consentimiento. El armario, el compositor de outfits y las recomendaciones básicas siguen disponibles sin ese proveedor.

No añadas claves `service_role` a variables públicas. `.env.local` está excluido de Git.

## Funcionalidad implementada

- Registro, inicio y cierre de sesión, confirmación de correo y recuperación de contraseña con Supabase Auth; sesión SSR en cookies y ruta principal protegida.
- Perfil de nombre para mostrar persistido con RLS. Se incluye el resumen técnico de privacidad en `/privacy`.
- Navegación responsive entre Inicio, Closet, Outfits y Perfil, con el icono de marca original.
- Closet privado con carga, validación de firma/tipo/tamaño, edición de nombre/categoría/subcategoría/color, filtros, orden, favoritos y borrado.
- Creación, favorito y borrado de outfits basados en prendas reales. Calendario mensual/semanal persistente con una asignación por día; asignar otro outfit reemplaza al existente.
- Estilista con clima real de Open-Meteo y selección de prendas propias. OpenAI es opcional; sin clave, se usa la curaduría por reglas, identificada en pantalla.
- Probador de FASHN integrado al flujo: consentimiento explícito, una prenda por generación, límite de tres pruebas cada 24 h, consulta de créditos, foto personal no guardada en O-CLOÜD, resultados privados eliminables y avisos de limitaciones. Requiere `FASHN_API_KEY` y cuenta con créditos.

## Pendientes de despliegue y aceptación final

Este cambio es local y no requiere migraciones; conserva el esquema y los datos actuales. Para una futura publicación, verifica autenticación y CRUD con una cuenta de prueba.

La aplicación conserva las fotografías originales de prendas en Storage privado. La composición de outfits se procesa localmente en el servidor y no depende de un proveedor de eliminación de fondo. OpenAI y FASHN siguen siendo opciones independientes en sus flujos correspondientes. No hay interfaz de perfil corporal, borrado autoservicio de cuenta ni edición/duplicado completo de outfits. El resumen `/privacy` no sustituye términos ni aviso legal revisados para el país de operación.

## Comprobaciones y despliegue

Comprobaciones locales: `npm run lint`, `npx tsc --noEmit` y `npm run build`. El CRUD de Supabase y proveedores requiere una sesión configurada con acceso a red y credenciales válidas, y no se considera probado hasta generar resultados reales. Para desplegar, configura las variables de `.env.example` como secretos del servidor en un host compatible con Next.js, aplica las dos migraciones, añade URLs de redirección de Auth para el dominio real y realiza los flujos de aceptación con una cuenta de prueba.
