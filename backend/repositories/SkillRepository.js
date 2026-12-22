'use strict';

const BaseRepository = require('./BaseRepository');

class SkillRepository extends BaseRepository {
  constructor() {
    super('skills');
  }

  async findByRagId(ragId) {
    const { data, error } = await this.supabase
      .from(this.table)
      .select('name, description, content')
      .eq('rag_id', ragId);

    this._throwIfError(error, `findByRagId(${ragId})`);
    return data || [];
  }

  async deleteSkill(ragId, skillId) {
    const { error } = await this.supabase
      .from(this.table)
      .delete()
      .eq('id', skillId)
      .eq('rag_id', ragId);

    this._throwIfError(error, `deleteSkill(${ragId}, ${skillId})`);
    return true;
  }
}

module.exports = new SkillRepository();
