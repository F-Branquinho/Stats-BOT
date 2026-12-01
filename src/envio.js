const { relatoriosPendentes } = require('./scheduler');
const { agoraLisboa, mesAnterior, intervaloDoMes } = require('./periodos');
const { tabelaEntre } = require('./leaderboard');
const { escolherVencedores, mensagemRelatorio } = require('./report');

/**
 * Posts one server's report for month 'YYYY-MM' in its report channel, once per month.
 * Used by the 1st-of-the-month job and by the "send now" button.
 * @returns {Promise<{ ok: true } | { ok: false, motivo: 'ja_enviado' | 'sem_canal' | 'erro', mensagem?: string }>}
 */
async function enviarRelatorio({ client, db, guildId, mes }) {
    const guild = client.guilds.cache.get(guildId);
    const cfg = db.servidor(guildId);
    if (db.relatorioEnviado(guildId, mes)) return { ok: false, motivo: 'ja_enviado' };
    if (!guild || !cfg.reportChannelId) return { ok: false, motivo: 'sem_canal' };
    try {
        const jogadores = db.jogadoresLigados();
        const discordDe = new Map(jogadores.map((j) => [j.steam64_id, j.discord_id]));
        const { desde, ate } = intervaloDoMes(mes);
        const vencedores = escolherVencedores(tabelaEntre(db, [...discordDe.keys()], desde, ate));
        // Only the players named in the report are pinged
        const mencionados = new Set();
        const mencao = (s) => {
            mencionados.add(discordDe.get(s));
            return `<@${discordDe.get(s)}>`;
        };
        const relatorio = mensagemRelatorio({ vencedores, mes, idioma: cfg.language, mencao });
        // The chosen role (e.g. @cs) is mentioned first, so everyone gets the report
        const content = cfg.reportRoleId ? `<@&${cfg.reportRoleId}>\n${relatorio}` : relatorio;

        const canal = await guild.channels.fetch(cfg.reportChannelId);
        if (!canal) throw new Error(`report channel ${cfg.reportChannelId} not found`);
        const allowedMentions = { users: [...mencionados], ...(cfg.reportRoleId && { roles: [cfg.reportRoleId] }) };
        await canal.send({ content, allowedMentions });
        db.marcarRelatorio(guildId, mes);
        console.log(`📊 Monthly report for ${mes} sent in ${guild.name}`);
        return { ok: true };
    } catch (error) {
        console.error(`❌ Could not send the ${mes} report in ${guild.name}:`, error.message);
        return { ok: false, motivo: 'erro', mensagem: error.message };
    }
}

/** Posts last month's report in every server that still needs it. */
async function enviarRelatorios({ client, db, agora = new Date() }) {
    const mes = mesAnterior(agoraLisboa(agora).mes);
    for (const guildId of relatoriosPendentes(db, [...client.guilds.cache.keys()], agora)) {
        await enviarRelatorio({ client, db, guildId, mes });
    }
}

module.exports = { enviarRelatorio, enviarRelatorios };
