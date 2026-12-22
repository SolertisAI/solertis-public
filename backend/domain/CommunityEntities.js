'use strict';

/**
 * @file CommunityEntities.js
 * @description Métodos de persistencia y recuperación para las Clases Entidad (`<<entity>>`)
 *   de Comunidad RAG (CU13): `RagStar`, `ForkLike`, `Discussion`, `DiscussionReply`,
 *   `RagScript`, `ScriptVote` y soporte de estrellas en `RagNode`.
 *
 *   Cada entidad es responsable de recuperar y guardar sus propios datos en `Database` (Supabase)
 *   e instanciar con `.new(...)`, cumpliendo los Criterios 1, 2 y 3 de la arquitectura BCE.
 */

const defaultSupabase = require('../lib/supabase');

/**
 * Extiende las clases entidad de `DomainEntities.js` con sus métodos de dominio/persistencia
 * para el Caso de Uso 13 (Comunidad RAG).
 *
 * @param {object} entities - Diccionario de clases de `DomainEntities.js`
 */
function attachCommunityEntityMethods(entities) {
  const {
    RagNode,
    RagStar,
    ForkLike,
    Discussion,
    DiscussionReply,
    RagScript,
    ScriptVote,
  } = entities;

  // ─── RagNode (estrellas / visibilidad comunitaria) ──────────────────────
  RagNode.getStarsCount = async function getStarsCount(ragId, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { data, error } = await client
      .from('rag_nodes')
      .select('stars')
      .eq('id', ragId)
      .single();
    if (error) throw error;
    const node = data ? RagNode.new(data) : null;
    return node?.stars ?? 0;
  };

  RagNode.getVisibility = async function getVisibility(ragId, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { data, error } = await client
      .from('rag_nodes')
      .select('id, visibility, creator_id')
      .eq('id', ragId)
      .single();
    if (error || !data) return null;
    return RagNode.new(data);
  };

  // ─── RagStar ────────────────────────────────────────────────────────────
  RagStar.findByRagAndUser = async function findByRagAndUser(ragId, userId, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { data, error } = await client
      .from('rag_stars')
      .select('id')
      .eq('rag_id', ragId)
      .eq('user_id', String(userId))
      .maybeSingle();
    if (error) throw error;
    return data ? RagStar.new(data) : null;
  };

  RagStar.getStatus = async function getStatus(ragId, userId, opts = {}) {
    const [existing, stars] = await Promise.all([
      RagStar.findByRagAndUser(ragId, userId, opts),
      RagNode.getStarsCount(ragId, opts),
    ]);
    return {
      starred: Boolean(existing),
      stars,
    };
  };

  RagStar.atomicToggle = async function atomicToggle(ragId, userId, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    return client.rpc('atomic_toggle_star', {
      p_rag_id: ragId,
      p_user_id: String(userId),
    });
  };

  // ─── ForkLike ───────────────────────────────────────────────────────────
  ForkLike.countByFork = async function countByFork(forkId, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { count, error } = await client
      .from('fork_likes')
      .select('id', { count: 'exact', head: true })
      .eq('fork_id', forkId);
    if (error) throw error;
    return count || 0;
  };

  ForkLike.findByForkAndUser = async function findByForkAndUser(forkId, userId, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { data, error } = await client
      .from('fork_likes')
      .select('id')
      .eq('fork_id', forkId)
      .eq('user_id', userId)
      .maybeSingle();
    if (error) throw error;
    return data ? ForkLike.new(data) : null;
  };

  ForkLike.getStatus = async function getStatus(forkId, userId = null, opts = {}) {
    const likes = await ForkLike.countByFork(forkId, opts);
    let liked = false;
    if (userId) {
      const likeRow = await ForkLike.findByForkAndUser(forkId, userId, opts);
      liked = Boolean(likeRow);
    }
    return { liked, likes };
  };

  ForkLike.atomicToggle = async function atomicToggle(forkId, userId, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    return client.rpc('atomic_toggle_fork_like', {
      p_rag_id: forkId,
      p_user_id: userId,
    });
  };

  // ─── Discussion ─────────────────────────────────────────────────────────
  Discussion.findRagIdById = async function findRagIdById(discussionId, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { data, error } = await client
      .from('discussions')
      .select('id, rag_id')
      .eq('id', discussionId)
      .single();
    if (error || !data) return null;
    return Discussion.new(data);
  };

  Discussion.findById = async function findById(discussionId, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { data, error } = await client
      .from('discussions')
      .select(`
                *,
                users!discussions_user_id_fkey (id, username, avatar_seed, avatar_style, avatar_url)
            `)
      .eq('id', discussionId)
      .single();

    if (error) {
      if (error.code === 'PGRST116') return null;
      throw error;
    }
    return data ? Discussion.new(data) : null;
  };

  Discussion.listPaginated = async function listPaginated(ragId, { limit, offset }, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    let query = client
      .from('discussions')
      .select(`
                id,
                rag_id,
                title,
                description,
                status,
                tags,
                votes,
                replies_count,
                created_at,
                updated_at,
                users!discussions_user_id_fkey (
                    id,
                    username,
                    avatar_seed,
                    avatar_style,
                    avatar_url
                )
            `)
      .eq('rag_id', ragId)
      .order('created_at', { ascending: false });

    if (typeof query.range === 'function') {
      query = query.range(offset, offset + limit - 1);
    }

    const { data, error } = await query;
    if (error) throw error;
    return (data || []).map((row) => Discussion.new(row));
  };

  Discussion.create = async function create(payload, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { data, error } = await client
      .from('discussions')
      .insert(payload)
      .select(`
                *,
                users!discussions_user_id_fkey (id, username, avatar_seed, avatar_style, avatar_url)
            `)
      .single();
    if (error) throw error;
    return data ? Discussion.new(data) : null;
  };

  // ─── DiscussionReply (tabla física: discussion_comments) ────────────────
  DiscussionReply.listPaginated = async function listPaginated(discussionId, { limit, offset }, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    let commQuery = client
      .from('discussion_comments')
      .select(`
                *,
                users!discussion_comments_user_id_fkey (id, username, avatar_seed, avatar_style, avatar_url)
            `)
      .eq('discussion_id', discussionId)
      .order('created_at', { ascending: true });

    if (typeof commQuery.range === 'function') {
      commQuery = commQuery.range(offset, offset + limit - 1);
    }

    const { data, error } = await commQuery;
    if (error) throw error;
    return (data || []).map((row) => DiscussionReply.new(row));
  };

  DiscussionReply.atomicAddReply = async function atomicAddReply(discussionId, userId, content, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { data, error } = await client.rpc('atomic_add_discussion_reply', {
      p_discussion_id: discussionId,
      p_user_id: userId,
      p_content: content,
    });

    if (error) {
      const err = new Error(error.message || 'Error al agregar comentario');
      if (error.message?.includes('DISCUSSION_NOT_FOUND')) {
        err.statusCode = 404;
      } else if (error.message?.includes('INVALID_PARAMS')) {
        err.statusCode = 400;
      } else {
        err.statusCode = 500;
      }
      throw err;
    }

    const rawReply = data?.reply || data;
    const reply = rawReply && typeof rawReply === 'object' ? DiscussionReply.new(rawReply) : rawReply;
    const repliesCount = data?.replies_count ?? null;
    return { reply, replies_count: repliesCount };
  };

  // ─── RagScript ──────────────────────────────────────────────────────────
  RagScript.create = async function create(payload, selectCols, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { data, error } = await client
      .from('rag_scripts')
      .insert(payload)
      .select(selectCols)
      .single();
    if (error) throw error;
    return data ? RagScript.new(data) : null;
  };

  RagScript.findByIdAndRag = async function findByIdAndRag(artifactId, ragId, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { data, error } = await client
      .from('rag_scripts')
      .select(opts.fields || 'id, user_id')
      .eq('id', artifactId)
      .eq('rag_id', ragId)
      .single();
    if (error || !data) return null;
    return RagScript.new(data);
  };

  RagScript.deleteById = async function deleteById(artifactId, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { error } = await client
      .from('rag_scripts')
      .delete()
      .eq('id', artifactId);
    if (error) throw error;
    return true;
  };

  // ─── ScriptVote ─────────────────────────────────────────────────────────
  ScriptVote.deleteByScriptId = async function deleteByScriptId(scriptId, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    await client.from('script_votes').delete().eq('script_id', scriptId);
  };

  return entities;
}

module.exports = {
  attachCommunityEntityMethods,
};
