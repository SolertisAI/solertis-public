require('dotenv').config();
const { createClient } = require('@supabase/supabase-js');
let crossFetch = globalThis.fetch;
try {
  crossFetch = require('cross-fetch');
} catch {
  crossFetch = globalThis.fetch;
}
const ws = require('ws');

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;

if (!supabaseUrl || !supabaseKey) {
  throw new Error(
    'SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY son requeridas en las variables de entorno.'
  );
}

/**
 * Wrapper de fetch con reintento automático ante errores DNS transitorios (EAI_AGAIN).
 */
const fetchWithRetry = async (url, options = {}, retries = 2, backoffMs = 500) => {
    for (let attempt = 0; attempt <= retries; attempt++) {
        try {
            return await crossFetch(url, options);
        } catch (err) {
            const isDnsError = err.code === 'EAI_AGAIN' || (err.message && err.message.includes('EAI_AGAIN'));
            if (isDnsError && attempt < retries) {
                console.warn(`[supabase] DNS error para ${url}, reintento ${attempt + 1}/${retries} en ${backoffMs}ms...`);
                await new Promise(r => setTimeout(r, backoffMs * (attempt + 1)));
                continue;
            }
            throw err;
        }
    }
};

const supabase = createClient(supabaseUrl, supabaseKey, {
    auth: { persistSession: false },
    realtime: { transport: ws },
    global: { fetch: fetchWithRetry },
});

module.exports = supabase;
