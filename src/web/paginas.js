// Landing page, server tables, player profiles and server settings
const { ChannelType, PermissionFlagsBits } = require('discord.js');
const { IDIOMAS } = require('../i18n');
const { definicoes } = require('../commands');
const { tabela, porMes } = require('../leaderboard');
const { temPermissao } = require('../membros');
const { escolherVencedores, premiosPorJogador } = require('../report');
const { intervalo, agoraLisboa, mesAnterior } = require('../periodos');
const { nomeDoMes } = require('../i18n');
const { enviarRelatorio } = require('../envio');
const { duos, mapas, mapasJogador, recordes } = require('../analises');
const views = require('./views');
const { TABELAS, ordemValida, paginaTabela, paginaPerfil } = require('./views-tabela');

const TIPOS_TEXTO = [ChannelType.GuildText, ChannelType.GuildAnnouncement];
const PERIODOS = new Set(['mes', 'mes_passado', 'sempre']);
const { ViewChannel, SendMessages, ManageGuild, MentionEveryone } = PermissionFlagsBits;
const ULTIMAS_PARTIDAS = 20;
// Match type filter → Leetify data sources (null: all counted types)
const FONTES = { todas: null, premier: ['matchmaking'], competitivo: ['matchmaking_competitive'], faceit: ['faceit'] };

function canaisDeTexto(guild) {
    return [...guild.channels.cache.values()]
        .filter((c) => TIPOS_TEXTO.includes(c.type))
        .sort((a, b) => (a.parent?.rawPosition ?? -1) - (b.parent?.rawPosition ?? -1) || a.rawPosition - b.rawPosition)
        .map((c) => ({ id: c.id, nome: c.name, categoria: c.parent?.name ?? null }));
}

/** Roles that can be mentioned in the report: not @everyone and not the bots' own roles, highest first. */
function cargosMencionaveis(guild) {
    return [...guild.roles.cache.values()]
        .filter((r) => r.id !== guild.id && !r.managed)
        .sort((a, b) => b.position - a.position)
        .map((r) => ({ id: r.id, nome: r.name }));
}

/** A role only pings if it is mentionable, or if the bot has Mention Everyone in the channel. */
function avisoCargo(guild, cfg) {
    const cargo = cfg.reportRoleId ? guild.roles.cache.get(cfg.reportRoleId) : null;
    if (!cargo || cargo.mentionable) return [];
    const canal = guild.channels.cache.get(cfg.reportChannelId);
    if (canal?.permissionsFor(guild.members.me)?.has(MentionEveryone)) return [];
    return [`@${cargo.name} isn't mentionable, so it won't notify anyone. In Discord, turn on "Allow anyone to @mention this role" for it, or give the bot the Mention @everyone permission.`];
}

/** What the bot is missing to post the report in the chosen channel. */
function permissoesEmFalta(guild, canalId) {
    const canal = guild.channels.cache.get(canalId);
    if (!canal) return [];
    const tem = canal.permissionsFor(guild.members.me);
    const faltam = [[ViewChannel, 'View Channel'], [SendMessages, 'Send Messages']].filter(([p]) => !tem?.has(p)).map(([, nome]) => nome);
    return faltam.length ? [`In #${canal.name} I'm missing: ${faltam.join(', ')}.`] : [];
}

function registar(app, { cliente, db, obterSessao, exigirSessao, exigirCsrf, campo }) {
    app.get('/', (req, res) => {
        res.send(views.paginaInicial({
            bot: cliente().user,
            sessao: obterSessao(req),
            comandos: definicoes.map((c) => ({ nome: c.name, descricao: c.description })),
            servidores: [...cliente().guilds.cache.values()]
                .map((g) => ({ id: g.id, nome: g.name, icon: g.icon }))
                .sort((a, b) => a.nome.localeCompare(b.nome)),
        }));
    });

    app.get('/dashboard', exigirSessao, (req, res) => {
        const { sessao } = req;
        const bot = cliente().guilds.cache;
        // Servers with the bot, and servers the user could add it to
        const lista = sessao.guilds
            .filter((g) => bot.has(g.id) || g.gerivel)
            .map((g) => ({ ...g, temBot: bot.has(g.id) }));
        if (sessao.dono) {
            // The bot owner also sees every server the bot is in
            const ids = new Set(lista.map((g) => g.id));
            for (const guild of bot.values()) {
                if (!ids.has(guild.id)) lista.push({ id: guild.id, nome: guild.name, icon: guild.icon, temBot: true, gerivel: true, comoDono: true });
            }
        }
        lista.sort((a, b) => Number(b.temBot) - Number(a.temBot) || a.nome.localeCompare(b.nome));
        res.send(views.paginaServidores({ sessao, servidores: lista }));
    });

    // Tables and profiles are public: anyone with the link sees them, logged in or not
    function servidorVisivel(req) {
        req.sessao = obterSessao(req);
        return cliente().guilds.cache.get(req.params.id) ?? null;
    }

    function semAcesso(res) {
        return res.status(404).send(views.paginaErro("This server doesn't exist or the bot isn't in it.", { estado: 'Not found' }));
    }

    /** Linked players who are members of the server, by Steam id. */
    // Every linked player is in the tables (the stats are public; admins remove players with /remove)
    function jogadoresLigados() {
        const jogadores = db.jogadoresLigados();
        return new Map(jogadores.map((j) => [j.steam64_id, j]));
    }

    app.get('/s/:id', async (req, res, next) => {
        try {
            const guild = servidorVisivel(req);
            if (!guild) return semAcesso(res);
            const periodo = PERIODOS.has(req.query.periodo) ? req.query.periodo : 'mes';
            // Each table has its own sort parameter (ordem, u, k, m); unknown columns fall back to the default
            const ordens = Object.fromEntries(TABELAS.map((t) => [t.param, ordemValida(t, req.query[t.param])]));
            const { ordem } = ordens;
            const tipo = Object.hasOwn(FONTES, req.query.tipo) ? req.query.tipo : 'todas';
            const fontes = FONTES[tipo];

            const jogadores = jogadoresLigados();
            const ids = [...jogadores.keys()];
            const linhas = tabela(db, ids, periodo, undefined, { fontes }).map((l) => {
                const j = jogadores.get(l.steam64Id);
                return { ...l, discordId: j.discord_id, nome: j.name ?? j.discord_id, avatar: j.avatar };
            });
            // Awards are monthly: who is leading this month, or who won last month
            const premios = periodo === 'sempre' ? new Map() : premiosPorJogador(escolherVencedores(linhas));
            const { desde, ate } = intervalo(periodo);
            const partidas = db.partidasDe(ids, desde, ate, fontes);
            res.send(paginaTabela({
                sessao: req.sessao, guild, linhas, periodo, ordem, ordens, tipo, premios,
                duos: duos(partidas), mapas: mapas(partidas), recordes: recordes(partidas),
            }));
        } catch (error) {
            next(error);
        }
    });

    app.get('/s/:id/p/:discordId', async (req, res, next) => {
        try {
            const guild = servidorVisivel(req);
            if (!guild) return semAcesso(res);
            const j = db.jogador(req.params.discordId);
            if (!j) {
                return res.status(404).send(views.paginaErro("This player isn't linked.", { estado: 'Not found', link: `/s/${guild.id}` }));
            }
            const partidas = db.partidasDe([j.steam64_id], null, null);
            res.send(paginaPerfil({
                sessao: req.sessao,
                guild,
                jogador: { nome: j.name ?? j.discord_id, avatar: j.avatar, discordId: j.discord_id, steam64Id: j.steam64_id },
                total: tabela(db, [j.steam64_id], 'sempre')[0] ?? null,
                meses: porMes(partidas),
                mapas: mapasJogador(partidas),
                partidas: partidas.slice(0, ULTIMAS_PARTIDAS),
            }));
        } catch (error) {
            next(error);
        }
    });

    // ---- Server settings: Manage Server (checked on every request) or bot owner

    async function servidorGerivel(req) {
        const guild = cliente().guilds.cache.get(req.params.id);
        if (!guild) return null;
        if (req.sessao.dono) return guild;
        return (await temPermissao(guild, req.sessao.userId, ManageGuild)) ? guild : null;
    }

    function negar(req, res) {
        const { id } = req.params;
        if (!cliente().guilds.cache.has(id) && req.sessao.guilds.some((g) => g.id === id && g.gerivel)) {
            return res.redirect(`/add?guild=${id}`);
        }
        return res.status(403).send(views.paginaErro("You don't have the Manage Server permission in this server.", { estado: 'No access', link: '/dashboard' }));
    }

    async function renderServidor(req, guild, { cfg, erros = [], guardado = false, relatorioEnviado = false } = {}) {
        const atual = cfg ?? db.servidor(guild.id);
        const mes = mesAnterior(agoraLisboa().mes);
        return views.paginaServidor({
            sessao: req.sessao,
            guild,
            canais: canaisDeTexto(guild),
            idiomas: IDIOMAS,
            cfg: atual,
            erros,
            avisos: [...permissoesEmFalta(guild, atual.reportChannelId), ...avisoCargo(guild, atual)],
            cargos: cargosMencionaveis(guild),
            guardado,
            jogadores: jogadoresLigados().size,
            relatorio: { mes, nome: nomeDoMes(mes, 'en'), enviado: db.relatorioEnviado(guild.id, mes) },
            relatorioEnviado,
        });
    }

    app.get('/server/:id', exigirSessao, async (req, res, next) => {
        try {
            const guild = await servidorGerivel(req);
            if (!guild) return negar(req, res);
            res.send(await renderServidor(req, guild, { guardado: req.query.saved === '1', relatorioEnviado: req.query.report === 'sent' }));
        } catch (error) {
            next(error);
        }
    });

    // Sends last month's report now (once per month), e.g. for a server set up after the month ended
    app.post('/server/:id/report', exigirSessao, exigirCsrf, async (req, res, next) => {
        try {
            const guild = await servidorGerivel(req);
            if (!guild) return negar(req, res);
            const mes = mesAnterior(agoraLisboa().mes);
            const r = await enviarRelatorio({ client: cliente(), db, guildId: guild.id, mes });
            if (r.ok) {
                console.log(`📊 [${guild.name}] Report for ${mes} sent by ${req.sessao.nome} (${req.sessao.userId})`);
                return res.redirect(`/server/${guild.id}?report=sent`);
            }
            const erros = {
                ja_enviado: ['That report was already sent.'],
                sem_canal: ['Choose a report channel and save first.'],
                erro: [`Discord refused the message: ${r.mensagem}. Check the bot's permissions in the report channel.`],
            }[r.motivo];
            res.status(400).send(await renderServidor(req, guild, { erros }));
        } catch (error) {
            next(error);
        }
    });

    app.post('/server/:id', exigirSessao, exigirCsrf, async (req, res, next) => {
        try {
            const guild = await servidorGerivel(req);
            if (!guild) return negar(req, res);

            const cfg = {
                reportChannelId: campo(req, 'reportChannelId') || null,
                language: campo(req, 'language'),
                reportEnabled: req.body.reportEnabled === 'on',
                reportRoleId: campo(req, 'reportRoleId') || null,
            };
            const erros = [];
            if (cfg.reportChannelId && !canaisDeTexto(guild).some((c) => c.id === cfg.reportChannelId)) erros.push('Choose a text channel for the report.');
            if (cfg.reportEnabled && !cfg.reportChannelId) erros.push('Choose the report channel, or turn the monthly report off.');
            if (!IDIOMAS[cfg.language]) erros.push('Choose a language.');
            if (cfg.reportRoleId && !cargosMencionaveis(guild).some((c) => c.id === cfg.reportRoleId)) erros.push('Choose a role from the list.');
            if (erros.length) return res.status(400).send(await renderServidor(req, guild, { cfg, erros }));

            db.guardarServidor(guild.id, cfg);
            console.log(`⚙ [${guild.name}] Settings saved by ${req.sessao.nome} (${req.sessao.userId})`);
            res.redirect(`/server/${guild.id}?saved=1`);
        } catch (error) {
            next(error);
        }
    });
}

module.exports = { registar };
