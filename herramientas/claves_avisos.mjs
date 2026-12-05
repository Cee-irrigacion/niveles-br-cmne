// Genera el par de claves de las notificaciones (VAPID) para la función «avisar» de Supabase.
// Lo corre César en su terminal:  node herramientas/claves_avisos.mjs
// No guarda nada en disco: muestra las dos claves para pegarlas en Supabase → Edge Functions → Secrets.
// La PRIVADA no se manda por chat ni se guarda en ningún archivo. La pública no es secreta.
import crypto from "node:crypto";

const ecdh = crypto.createECDH("prime256v1");
ecdh.generateKeys();
const b64url = (b) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
console.log("\nPegá estas dos en Supabase → Edge Functions → Secrets (Add new secret):\n");
console.log("  Nombre: VAPID_PUBLICA");
console.log("  Valor:  " + b64url(ecdh.getPublicKey()) + "\n");
console.log("  Nombre: VAPID_PRIVADA");
const priv = ecdh.getPrivateKey();
console.log("  Valor:  " + b64url(Buffer.concat([Buffer.alloc(32 - priv.length), priv])) + "\n");
console.log("La privada no se comparte con nadie (tampoco con Claude). Si se pierde, se generan otras y cada");
console.log("celular tiene que volver a tocar «Activar avisos».\n");
