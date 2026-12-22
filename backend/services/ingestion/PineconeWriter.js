'use strict';

const pineconeHelper = require('../vector-stores/PineconeHelper');

const MAX_METADATA_BYTES = 35000;

const truncateStr = (str, maxBytes) => {
    if (!str) return '';
    let encoded = Buffer.byteLength(str, 'utf-8');
    if (encoded <= maxBytes) return str;
    let truncated = str.slice(0, Math.floor(str.length * maxBytes / encoded));
    while (Buffer.byteLength(truncated, 'utf-8') > maxBytes) {
        truncated = truncated.slice(0, -1);
    }
    return truncated;
};

const buildMetadata = (chunk, source, ragId) => {
    const meta = {
        source_id: source.sourceId,
        source_name: source.name,
        chunk_id: chunk.chunkId,
        rag_id: ragId,
        voi: chunk.voi ?? 0.5,
    };

    const contributorId = source.contributorId || chunk.contributorId;
    const contributorName = source.contributorName || chunk.contributorName;
    const contributionId = source.contributionId || chunk.contributionId;
    const userId = source.userId || chunk.userId;

    if (contributorId) meta.contributor_id = String(contributorId).slice(0, 256);
    if (contributorName) meta.contributor_name = String(contributorName).slice(0, 256);
    if (contributionId) meta.contribution_id = String(contributionId).slice(0, 256);
    if (userId) meta.user_id = String(userId).slice(0, 256);

    const conceptsStr = JSON.stringify(chunk.concepts || []);
    const relationsStr = JSON.stringify(chunk.relations || []);
    const conceptsBytes = Buffer.byteLength(conceptsStr, 'utf-8');
    const relationsBytes = Buffer.byteLength(relationsStr, 'utf-8');
    const overhead = 1000;

    const contentMaxBytes = MAX_METADATA_BYTES - overhead - conceptsBytes - relationsBytes;
    meta.content = truncateStr(chunk.content, Math.max(contentMaxBytes, 500));
    meta.concepts = truncateStr(conceptsStr, 5000);
    meta.relations = truncateStr(relationsStr, 5000);

    return meta;
};

const writeToPinecone = async (pineconeCreds, payload, ragId) => {
    const { source, chunks } = payload;

    const vectors = chunks.map((chunk) => ({
        id: chunk.chunkId,
        values: chunk.embedding,
        metadata: buildMetadata(chunk, source, ragId),
    }));

    await pineconeHelper.upsertVectors(pineconeCreds, ragId, vectors);

    console.log(`[PineconeWriter] ${vectors.length} vectores insertados en namespace ${ragId}`);
};

module.exports = { writeToPinecone };
