import Link from 'next/link';

export const metadata = { title: 'Privacidad y uso de IA · O-CLOÜD' };

export default function PrivacyPage() {
  return <main className="legal-page"><div className="eyebrow">O-CLOÜD · INFORMACIÓN</div><h1>Privacidad y uso de IA</h1><p className="legal-updated">Resumen informativo de la versión actual de la aplicación.</p>
    <section><h2>Datos y almacenamiento</h2><p>La autenticación se gestiona con Supabase Auth. El nombre de perfil, prendas, outfits, calendario y resultados que guardes se asocian a tu cuenta. Las fotografías se guardan en buckets privados y se sirven mediante enlaces temporales autenticados. La política RLS de la base de datos limita las filas al propietario.</p></section>
    <section><h2>Servicios externos opcionales</h2><p>Las fotografías de las prendas se conservan como imágenes originales y la composición de outfits se procesa en O-CLOÜD, sin enviarlas a un servicio de eliminación de fondo. Si se configura OpenAI, el estilista puede enviar nombres, categorías, colores y clima, sin fotografías. El clima puede consultarse mediante Open-Meteo después de que permitas usar la ubicación del dispositivo; las coordenadas no se guardan en O-CLOÜD.</p></section>
    <section><h2>Control de tus datos</h2><p>Puedes eliminar prendas y outfits desde la aplicación y cerrar sesión desde Perfil. La eliminación completa de la cuenta requiere actualmente gestionarse desde el proyecto Supabase; la función de autoservicio para borrar la cuenta aún no está implementada.</p></section>
    <p className="legal-disclaimer">Este resumen describe el comportamiento técnico actual; no es un aviso legal completo. Antes de operar públicamente o en una jurisdicción concreta, revisa con asesoría legal los términos, plazos de conservación, derechos y contratos de proveedores aplicables.</p><Link href="/" className="text-button">← Volver a O-CLOÜD</Link>
  </main>;
}
