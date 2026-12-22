'use strict';

/**
 * @file UserRepository.js
 * @description Repositorio para la tabla `users`.
 * Centraliza todas las queries a la tabla de usuarios, eliminando
 * el acceso directo a Supabase en UserService y AuthService.
 */

const BaseRepository = require('./BaseRepository');
const { USER_PROFILE_FIELDS } = require('../lib/queryHelpers');

// Campos adicionales para uso interno (owner/auth) — alineados 100% con columnas reales de `public.users`
const USER_FULL_FIELDS = `${USER_PROFILE_FIELDS}, bio, email, location, website, pronouns, skills, github, twitter, linkedin, rags_created, contributions, trust_score, credits, created_at, contributor_mode`;

class UserRepository extends BaseRepository {
    constructor() {
        super('users', USER_PROFILE_FIELDS);
    }

    /**
     * Busca un usuario por su username para perfil público.
     * @param {string} username
     * @returns {Promise<object|null>}
     */
    async findByUsername(username) {
        const { data, error } = await this.supabase
            .from(this.table)
            .select(USER_PROFILE_FIELDS)
            .eq('username', username)
            .single();

        // PGRST116 = no rows → retornar null en vez de lanzar error
        if (error && error.code === 'PGRST116') return null;
        this._throwIfError(error, `findByUsername(${username})`);
        return data;
    }

    /**
     * Busca un usuario por su correo electrónico (1 usuario por email estricto).
     * @param {string} email
     * @returns {Promise<object|null>}
     */
    async findByEmail(email) {
        if (!email) return null;
        const normalizedEmail = email.trim().toLowerCase();
        const { data, error } = await this.supabase
            .from(this.table)
            .select(USER_FULL_FIELDS)
            .eq('email', normalizedEmail)
            .single();

        if (error && error.code === 'PGRST116') return null;
        this._throwIfError(error, `findByEmail(${email})`);
        return data;
    }

    /**
     * Busca un usuario por su ID con campos internos (auth, créditos, etc.).
     * @param {string} userId
     * @returns {Promise<object|null>}
     */
    async findById(userId) {
        const { data, error } = await this.supabase
            .from(this.table)
            .select(USER_FULL_FIELDS)
            .eq('id', userId)
            .single();

        if (error && error.code === 'PGRST116') return null;
        this._throwIfError(error, `findById(${userId})`);
        return data;
    }

    /**
     * Actualiza el perfil de un usuario.
     * @param {string} userId
     * @param {object} updates
     * @returns {Promise<void>}
     */
    async update(userId, updates) {
        await this.updateBy('id', userId, updates);
    }

    /**
     * Actualiza el perfil de forma segura y retorna la fila actualizada con proyección explícita.
     * @param {string} userId
     * @param {object} allowedFields
     * @returns {Promise<object|null>}
     */
    async updateProfileSafe(userId, allowedFields) {
        const query = this.supabase
            .from(this.table)
            .update(allowedFields)
            .eq('id', userId);

        if (query && typeof query.select === 'function') {
            const { data, error } = await query.select(USER_FULL_FIELDS).single();
            if (error && error.code === 'PGRST116') return null;
            this._throwIfError(error, `updateProfileSafe(${userId})`);
            return data;
        }

        const { error } = await query;
        this._throwIfError(error, `updateProfileSafe(${userId})`);
        return this.findById(userId);
    }

    /**
     * Obtiene conteos de actividad del usuario (RAGs creados y contribuciones)
     * usando proyecciones mínimas `select('id', { count: 'exact', head: true })`.
     * @param {string} userId
     * @returns {Promise<{ rags_created: number, contributions_count: number, contributions: number }>}
     */
    async getActivityCounts(userId) {
        const [ragCountResult, contribCountResult] = await Promise.all([
            this.supabase
                .from('rag_nodes')
                .select('id', { count: 'exact', head: true })
                .eq('creator_id', userId),
            this.supabase
                .from('contributions')
                .select('id', { count: 'exact', head: true })
                .eq('user_id', userId),
        ]);

        const ragsCreated = ragCountResult?.count ?? 0;
        const contributionsCount = contribCountResult?.count ?? 0;

        return {
            rags_created: ragsCreated,
            contributions_count: contributionsCount,
            contributions: contributionsCount,
        };
    }

    /**
     * Anonimiza atómicamente la fila de `users` (GDPR — Derecho al Olvido).
     * Intenta invocar la RPC `atomic_gdpr_anonymize_user` si existe en BD;
     * en caso de que aún no esté desplegada (Expand-and-Contract), aplica fallback
     * vía `update`, reintentando sin `anonymized_at` si la columna aditiva aún no existe.
     *
     * @param {string} userId
     * @param {object} anonymizedPayload
     * @param {string|null} [idempotencyKey=null]
     * @returns {Promise<{ anonymized: boolean, viaRpc: boolean, anonymizedAt: string }>}
     */
    async anonymizeUserAtomic(userId, anonymizedPayload, idempotencyKey = null) {
        const anonymizedAt = anonymizedPayload?.anonymized_at || new Date().toISOString();

        if (typeof this.supabase.rpc === 'function') {
            const { data, error } = await this.supabase.rpc('atomic_gdpr_anonymize_user', {
                p_user_id: userId,
                p_idempotency_key: idempotencyKey || `gdpr_erase:${userId}`,
            });

            if (!error && data && data.success !== false) {
                return {
                    anonymized: true,
                    viaRpc: true,
                    anonymizedAt: data.anonymized_at || anonymizedAt,
                    rpcData: data,
                };
            }

            if (error) {
                const msg = String(error.message || '');
                const isMissingRpc =
                    error.code === '42883' ||
                    error.code === 'PGRST202' ||
                    msg.includes('Could not find the function') ||
                    msg.includes('does not exist');

                if (!isMissingRpc) {
                    if (msg.includes('ACTIVE_ESCROW_HOLDS')) {
                        const conflictErr = new Error('No se puede eliminar la cuenta mientras existan retenciones de escrow activas.');
                        conflictErr.statusCode = 409;
                        conflictErr.code = 'ACTIVE_ESCROW_HOLDS';
                        throw conflictErr;
                    }
                    this._throwIfError(error, `anonymizeUserAtomic(${userId})`);
                }
            } else if (data && data.success === false) {
                const err = new Error(data.error || 'No se pudo completar la anonimización GDPR.');
                err.statusCode = data.error === 'ACTIVE_ESCROW_HOLDS' ? 409 : 500;
                err.code = data.error || 'GDPR_ANONYMIZE_FAILED';
                throw err;
            }
        }

        // Fallback compatible con esquema pre-migración (Expand-and-Contract)
        const { error: updateErr } = await this.supabase
            .from(this.table)
            .update(anonymizedPayload)
            .eq('id', userId);

        if (updateErr) {
            const msg = String(updateErr.message || '');
            const missingOptionalColumn =
                (updateErr.code === '42703' || updateErr.code === 'PGRST204') &&
                msg.includes('anonymized_at');

            if (missingOptionalColumn && anonymizedPayload && 'anonymized_at' in anonymizedPayload) {
                const { anonymized_at: _omit, ...fallbackPayload } = anonymizedPayload;
                const { error: retryErr } = await this.supabase
                    .from(this.table)
                    .update(fallbackPayload)
                    .eq('id', userId);
                this._throwIfError(retryErr, `anonymizeUserAtomic.fallback(${userId})`);
            } else {
                this._throwIfError(updateErr, `anonymizeUserAtomic(${userId})`);
            }
        }

        return {
            anonymized: true,
            viaRpc: false,
            anonymizedAt,
        };
    }

    /**
     * Obtiene los créditos de un usuario.
     * @param {string} userId
     * @returns {Promise<number>}
     */
    async getCredits(userId) {
        const { data, error } = await this.supabase
            .from(this.table)
            .select('credits')
            .eq('id', userId)
            .single();

        if (error && error.code === 'PGRST116') {
            throw Object.assign(new Error('Usuario no encontrado.'), { statusCode: 404 });
        }
        this._throwIfError(error, `getCredits(${userId})`);
        return Number(data?.credits) || 0;
    }
}

module.exports = new UserRepository();
