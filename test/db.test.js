const { test } = require('node:test');
const assert = require('node:assert');
const { abrirBD } = require('../src/db');
const partidas = require('./fixtures/partidas.json');

const premier = partidas[0];
const wingman = partidas.find((m) => m.data_source === 'matchmaking_wingman');

function stats(match, steam64Id) {
    return { ...match.stats[0], steam64_id: steam64Id };
}

test('ligarJogador saves the link and reads it back', () => {
    const db = abrirBD(':memory:');
    assert.deepStrictEqual(db.ligarJogador({ discordId: 'd1', steam64Id: 's1', nome: 'Ana', avatar: null }), { ok: true });
    assert.strictEqual(db.jogador('d1').steam64_id, 's1');
    assert.strictEqual(db.jogadorPorSteam('s1').discord_id, 'd1');
    assert.strictEqual(db.jogador('d1').leetify_status, 'ok');
    assert.strictEqual(db.jogadoresLigados().length, 1);
});

test('steam já ligada: another Discord user cannot take it', () => {
    const db = abrirBD(':memory:');
    db.ligarJogador({ discordId: 'd1', steam64Id: 's1', nome: 'Ana' });
    assert.deepStrictEqual(db.ligarJogador({ discordId: 'd2', steam64Id: 's1', nome: 'Rui' }), { ok: false, motivo: 'steam_ocupada' });
    assert.strictEqual(db.jogadorPorSteam('s1').discord_id, 'd1');
    assert.strictEqual(db.jogador('d2'), undefined);
});

test('linking again with the same Discord user replaces the Steam account', () => {
    const db = abrirBD(':memory:');
    db.ligarJogador({ discordId: 'd1', steam64Id: 's1', nome: 'Ana' });
    db.ligarJogador({ discordId: 'd1', steam64Id: 's2', nome: 'Ana' });
    assert.strictEqual(db.jogador('d1').steam64_id, 's2');
    assert.strictEqual(db.jogadoresLigados().length, 1);
});

test('desligarJogador removes the link', () => {
    const db = abrirBD(':memory:');
    db.ligarJogador({ discordId: 'd1', steam64Id: 's1', nome: 'Ana' });
    db.desligarJogador('d1');
    assert.strictEqual(db.jogador('d1'), undefined);
});

test('marcarEstado and marcarRecolha update the player', () => {
    const db = abrirBD(':memory:');
    db.ligarJogador({ discordId: 'd1', steam64Id: 's1', nome: 'Ana' });
    db.marcarEstado('s1', 'not_found');
    db.marcarRecolha('s1', '2026-10-22T16:00:00.000Z');
    assert.strictEqual(db.jogador('d1').leetify_status, 'not_found');
    assert.strictEqual(db.jogador('d1').last_fetched_at, '2026-10-22T16:00:00.000Z');
});

test('mesma partida para dois jogadores: stored once, one row per player, no duplicates', () => {
    const db = abrirBD(':memory:');
    assert.strictEqual(db.guardarPartida(premier, stats(premier, 's1')), true);
    assert.strictEqual(db.guardarPartida(premier, stats(premier, 's2')), true);
    assert.strictEqual(db.guardarPartida(premier, stats(premier, 's1')), false);
    assert.strictEqual(db.guardarPartida(premier, stats(premier, 's2')), false);
    assert.strictEqual(db.contarPartidas(), 1);
    assert.strictEqual(db.partidasDe(['s1', 's2'], null, null).length, 2);
});

test('guardarPartida computes result, rating and points', () => {
    const db = abrirBD(':memory:');
    db.guardarPartida(premier, stats(premier, 's1'));
    const [p] = db.partidasDe(['s1'], null, null);
    assert.strictEqual(p.result, 'V');
    assert.strictEqual(p.hltv_rating, 1.68);
    assert.strictEqual(p.points, 8);
    assert.strictEqual(p.map_name, 'de_dust2');
    assert.strictEqual(p.finished_at, premier.finished_at);
});

test('a match that does not count is stored but left out of partidasDe', () => {
    const db = abrirBD(':memory:');
    assert.strictEqual(db.guardarPartida(wingman, stats(wingman, 's1')), true);
    assert.strictEqual(db.guardarPartida(wingman, stats(wingman, 's1')), false);
    assert.strictEqual(db.partidasDe(['s1'], null, null).length, 0);
});

test('a match without id or finished_at is skipped without throwing', () => {
    const db = abrirBD(':memory:');
    assert.strictEqual(db.guardarPartida({ ...premier, finished_at: undefined }, stats(premier, 's1')), false);
    assert.strictEqual(db.guardarPartida({ ...premier, id: undefined }, stats(premier, 's1')), false);
    assert.strictEqual(db.contarPartidas(), 0);
});

test('a ban flagged after the first fetch stops the match from counting', () => {
    const db = abrirBD(':memory:');
    db.guardarPartida(premier, stats(premier, 's1'));
    db.guardarPartida(premier, stats(premier, 's2'));
    assert.strictEqual(db.partidasDe(['s1', 's2'], null, null).length, 2);
    assert.strictEqual(db.guardarPartida({ ...premier, has_banned_player: true }, stats(premier, 's1')), false);
    assert.strictEqual(db.partidasDe(['s1', 's2'], null, null).length, 0);
    // A later answer without the flag doesn't undo it
    db.guardarPartida({ ...premier, has_banned_player: false }, stats(premier, 's1'));
    db.guardarPartida({ ...premier, has_banned_player: false }, stats(premier, 's3'));
    assert.strictEqual(db.partidasDe(['s1', 's2', 's3'], null, null).length, 0);
});

test('partidasDe filters by date range [desde, ate)', () => {
    const db = abrirBD(':memory:');
    db.guardarPartida(premier, stats(premier, 's1'));
    const t = premier.finished_at;
    assert.strictEqual(db.partidasDe(['s1'], t, null).length, 1);
    assert.strictEqual(db.partidasDe(['s1'], null, t).length, 0);
    assert.strictEqual(db.partidasDe([], null, null).length, 0);
});

test('guardarPerfil keeps the latest Leetify ratings', () => {
    const db = abrirBD(':memory:');
    db.guardarPerfil('s1', { rating: { aim: 80.5, utility: 50, positioning: 60 }, ranks: { premier: 15000, faceit_elo: 1800 } });
    assert.strictEqual(db.perfil('s1').aim, 80.5);
    assert.strictEqual(db.perfil('s1').premier, 15000);
});

test('servidor defaults and guardarServidor', () => {
    const db = abrirBD(':memory:');
    assert.deepStrictEqual(db.servidor('g1'), { reportChannelId: null, language: 'pt', reportEnabled: true, configuredAt: null, reportRoleId: null });
    db.guardarServidor('g1', { reportChannelId: 'c1', language: 'en', reportEnabled: false }, new Date('2026-10-01T00:00:00Z'));
    assert.deepStrictEqual(db.servidor('g1'), { reportChannelId: 'c1', language: 'en', reportEnabled: false, configuredAt: '2026-10-01T00:00:00.000Z', reportRoleId: null });
});

test('relatorioEnviado / marcarRelatorio per guild and month', () => {
    const db = abrirBD(':memory:');
    assert.strictEqual(db.relatorioEnviado('g1', '2026-10'), false);
    db.marcarRelatorio('g1', '2026-10');
    assert.strictEqual(db.relatorioEnviado('g1', '2026-10'), true);
    assert.strictEqual(db.relatorioEnviado('g1', '2026-11'), false);
    assert.strictEqual(db.relatorioEnviado('g2', '2026-10'), false);
});

test('request counter per day', () => {
    const db = abrirBD(':memory:');
    assert.strictEqual(db.pedidosHoje('2026-10-22'), 0);
    db.contarPedido('2026-10-22');
    db.contarPedido('2026-10-22');
    assert.strictEqual(db.pedidosHoje('2026-10-22'), 2);
    assert.strictEqual(db.pedidosHoje('2026-10-23'), 0);
});

test('ligarJogador with forcar moves a Steam account to another Discord user', () => {
    const db = abrirBD(':memory:');
    db.ligarJogador({ discordId: 'd1', steam64Id: 's1', nome: 'Ana' });
    assert.deepStrictEqual(db.ligarJogador({ discordId: 'd2', steam64Id: 's1', nome: 'Rui', forcar: true }), { ok: true, movidoDe: 'd1' });
    assert.strictEqual(db.jogadorPorSteam('s1').discord_id, 'd2');
    assert.strictEqual(db.jogador('d1'), undefined);
});

test('HE damage is stored as totals (average per HE × HEs thrown)', () => {
    const db = abrirBD(':memory:');
    db.guardarPartida(premier, { ...stats(premier, 's1'), he_thrown: 8, he_foes_damage_avg: 4.75, he_friends_damage_avg: 0.625 });
    const [p] = db.partidasDe(['s1'], null, null);
    assert.strictEqual(p.he_foes_damage, 38);
    assert.strictEqual(p.he_friends_damage, 5);
});

test('an existing database gets the HE columns, and old matches are filled in when seen again', () => {
    const fs = require('fs');
    const os = require('os');
    const path = require('path');
    const ficheiro = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'stats-db-')), 'stats.db');
    const antiga = abrirBD(ficheiro);
    antiga.guardarPartida(premier, stats(premier, 's1'));
    // Turn it into a v1 database, from before the HE columns
    antiga.bd.exec('ALTER TABLE player_matches DROP COLUMN he_foes_damage; ALTER TABLE player_matches DROP COLUMN he_friends_damage;');
    antiga.bd.pragma('user_version = 1');
    antiga.fechar();

    const db = abrirBD(ficheiro);
    assert.strictEqual(db.partidasDe(['s1'], null, null)[0].he_foes_damage, null);
    const novo = db.guardarPartida(premier, { ...stats(premier, 's1'), he_thrown: 10, he_foes_damage_avg: 2.4, he_friends_damage_avg: 0 });
    assert.strictEqual(novo, false);
    assert.strictEqual(db.partidasDe(['s1'], null, null)[0].he_foes_damage, 24);
    assert.strictEqual(db.bd.pragma('user_version', { simple: true }), 6);
    db.fechar();
});

const COLUNAS_V3 = ['total_damage', 'flash_duration', 'flash_assist', 'utility_on_death', 'mvps', 'trade_kill_attempts', 'trade_kills_succeed',
    'traded_death_attempts', 'traded_deaths_succeed', 'shots_fired', 'shots_hit_foe', 'spray_accuracy', 'counter_strafing_good', 'counter_strafing_all'];

test('v3 stats are stored: damage, flash duration and assists, unused utility, trades, MVPs, aim details', () => {
    const db = abrirBD(':memory:');
    db.guardarPartida(premier, {
        ...stats(premier, 's1'), total_damage: 2004, flashbang_hit_foe_avg_duration: 3.5, flash_assist: 4, utility_on_death_avg: 52.6,
        mvps: 3, trade_kill_attempts: 7, trade_kills_succeed: 3, traded_death_attempts: 6, traded_deaths_succeed: 2,
        shots_fired: 405, shots_hit_foe: 63, spray_accuracy: 0.35, counter_strafing_shots_good: 51, counter_strafing_shots_all: 63,
    });
    const [p] = db.partidasDe(['s1'], null, null);
    assert.deepStrictEqual(COLUNAS_V3.map((c) => p[c]), [2004, 3.5, 4, 52.6, 3, 7, 3, 6, 2, 405, 63, 0.35, 51, 63]);
});

test('a v2 database gets the v3 columns, filled in when Leetify sends the match again', () => {
    const fs = require('fs');
    const os = require('os');
    const path = require('path');
    const ficheiro = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'stats-db-')), 'stats.db');
    const antiga = abrirBD(ficheiro);
    antiga.guardarPartida(premier, stats(premier, 's1'));
    for (const c of COLUNAS_V3) antiga.bd.exec(`ALTER TABLE player_matches DROP COLUMN ${c}`);
    antiga.bd.exec('ALTER TABLE player_profile DROP COLUMN clutch; ALTER TABLE player_profile DROP COLUMN opening;');
    antiga.bd.pragma('user_version = 2');
    antiga.fechar();

    const db = abrirBD(ficheiro);
    assert.strictEqual(db.partidasDe(['s1'], null, null)[0].total_damage, null);
    db.guardarPartida(premier, { ...stats(premier, 's1'), total_damage: 1974, mvps: 2 });
    const [p] = db.partidasDe(['s1'], null, null);
    assert.strictEqual(p.total_damage, 1974);
    assert.strictEqual(p.mvps, 2);
    assert.strictEqual(db.bd.pragma('user_version', { simple: true }), 6);
    db.fechar();
});

test('guardarPerfil also keeps the clutch and opening ratings', () => {
    const db = abrirBD(':memory:');
    db.guardarPerfil('s1', { rating: { aim: 85, clutch: 0.1221, opening: -0.0021 } });
    assert.strictEqual(db.perfil('s1').clutch, 0.1221);
    assert.strictEqual(db.perfil('s1').opening, -0.0021);
});

test('v4 stats are stored: team, CT/T rating, rounds survived, shots that hit teammates', () => {
    const db = abrirBD(':memory:');
    db.guardarPartida(premier, {
        ...stats(premier, 's1'), initial_team_number: 3, ct_leetify_rating: 0.0572, t_leetify_rating: -0.0365, rounds_survived: 16, shots_hit_friend: 2,
    });
    const [p] = db.partidasDe(['s1'], null, null);
    assert.deepStrictEqual([p.team, p.ct_leetify, p.t_leetify, p.rounds_survived, p.shots_hit_friend], [3, 0.0572, -0.0365, 16, 2]);
});

test('partidasDe can keep only some match types', () => {
    const db = abrirBD(':memory:');
    const faceit = partidas.find((m) => m.data_source === 'faceit');
    db.guardarPartida(premier, stats(premier, 's1'));
    db.guardarPartida(faceit, stats(faceit, 's1'));
    assert.strictEqual(db.partidasDe(['s1'], null, null).length, 2);
    assert.deepStrictEqual(db.partidasDe(['s1'], null, null, ['faceit']).map((p) => p.data_source), ['faceit']);
    assert.deepStrictEqual(db.partidasDe(['s1'], null, null, ['matchmaking', 'matchmaking_competitive']).map((p) => p.data_source), ['matchmaking']);
});

test('guardarPerfil also keeps the FACEIT level', () => {
    const db = abrirBD(':memory:');
    db.guardarPerfil('s1', { ranks: { premier: 22699, faceit: 10, faceit_elo: 2100 } });
    assert.strictEqual(db.perfil('s1').faceit, 10);
});

test('rank history: one snapshot per day, with the start and end of a period', () => {
    const db = abrirBD(':memory:');
    db.guardarRank('s1', '2026-09-30T20:00:00.000Z', { premier: 15000, faceitElo: 1800 });
    db.guardarRank('s1', '2026-10-05T20:00:00.000Z', { premier: 15500, faceitElo: 1850 });
    db.guardarRank('s1', '2026-10-05T23:00:00.000Z', { premier: 15600, faceitElo: 1860 }); // same Lisbon day: replaces
    db.guardarRank('s1', '2026-10-20T20:00:00.000Z', { premier: 16200, faceitElo: 1900 });
    db.guardarRank('s2', '2026-10-10T20:00:00.000Z', { premier: 9000, faceitElo: null });

    const outubro = db.ranksEntre(['s1', 's2'], '2026-09-30T23:00:00.000Z', '2026-10-31T23:59:00.000Z');
    // s1 starts from its last snapshot before the month, s2 from its first one in the month
    assert.deepStrictEqual(outubro.get('s1'), { inicio: { premier: 15000, faceitElo: 1800 }, fim: { premier: 16200, faceitElo: 1900 } });
    assert.deepStrictEqual(outubro.get('s2'), { inicio: { premier: 9000, faceitElo: null }, fim: { premier: 9000, faceitElo: null } });
    assert.strictEqual(db.ranksEntre(['s1'], '2026-10-06T00:00:00.000Z', '2026-10-07T00:00:00.000Z').get('s1').fim.premier, 15600);
    assert.strictEqual(db.ranksEntre(['s3'], null, null).get('s3'), undefined);
});

const faceitHistorico = require('./fixtures/faceit-historico.json');
const faceitStats = require('./fixtures/faceit-stats.json');
const { converterPartida } = require('../src/faceit');

function versaoFaceit(steam64Id = 's1') {
    return converterPartida(faceitHistorico.items[0], faceitStats, '62cbcad9-3f4b-4788-ac14-291659b28a71', steam64Id);
}
function versaoLeetify(steam64Id = 's1') {
    const f = versaoFaceit(steam64Id);
    return { match: { ...f.match, id: 'uuid-da-leetify' }, stats: { ...f.stats, leetify_rating: 0.02, flashbang_hit_friend: 3 } };
}

test('a FACEIT-only match is stored and counted', () => {
    const db = abrirBD(':memory:');
    const { match, stats: s } = versaoFaceit();
    assert.strictEqual(db.guardarPartida(match, s), true);
    const [p] = db.partidasDe(['s1'], null, null);
    assert.strictEqual(p.data_source, 'faceit');
    assert.strictEqual(p.kills, 17);
});

test('when Leetify later has the same FACEIT match, its richer version replaces the FACEIT one', () => {
    const db = abrirBD(':memory:');
    db.guardarPartida(versaoFaceit().match, versaoFaceit().stats);
    db.guardarPartida(versaoFaceit('s2').match, versaoFaceit('s2').stats);
    assert.strictEqual(db.guardarPartida(versaoLeetify().match, versaoLeetify().stats), true);
    const partidas = db.partidasDe(['s1', 's2'], null, null);
    assert.deepStrictEqual(partidas.map((p) => p.match_id), ['uuid-da-leetify']);
    assert.strictEqual(partidas[0].leetify_rating, 0.02);
    assert.strictEqual(db.contarPartidas(), 1);
});

test('a FACEIT match Leetify already has is skipped', () => {
    const db = abrirBD(':memory:');
    db.guardarPartida(versaoLeetify().match, versaoLeetify().stats);
    assert.strictEqual(db.guardarPartida(versaoFaceit().match, versaoFaceit().stats), false);
    assert.strictEqual(db.contarPartidas(), 1);
    assert.strictEqual(db.temPartidaFaceit('1-d573d1e9-0bc0-4f69-89a2-d2c4f1397e9d'), true);
    assert.strictEqual(db.temPartidaFaceit('1-outra'), false);
});

test('the FACEIT account of a player is remembered (empty string: no account)', () => {
    const db = abrirBD(':memory:');
    db.ligarJogador({ discordId: 'd1', steam64Id: 's1', nome: 'Ana' });
    db.marcarFaceit('s1', 'fid-1', '2026-10-28T20:00:00.000Z');
    assert.strictEqual(db.jogador('d1').faceit_id, 'fid-1');
    assert.strictEqual(db.jogador('d1').faceit_at, '2026-10-28T20:00:00.000Z');
    db.marcarFaceit('s1', '', '2026-10-29T20:00:00.000Z');
    assert.strictEqual(db.jogador('d1').faceit_id, '');
});

test('guardarFaceitRank sets the FACEIT level and ELO, also without a Leetify profile', () => {
    const db = abrirBD(':memory:');
    db.guardarFaceitRank('s1', { nivel: 10, elo: 2018 });
    assert.deepStrictEqual([db.perfil('s1').faceit, db.perfil('s1').faceit_elo], [10, 2018]);
    db.guardarPerfil('s1', { rating: { aim: 80 }, ranks: { premier: 23940, faceit: 9, faceit_elo: null } });
    // Leetify's missing ELO doesn't wipe FACEIT's
    assert.strictEqual(db.perfil('s1').faceit_elo, 2018);
});

test('a later rank snapshot on the same day fills in what the first one lacked', () => {
    const db = abrirBD(':memory:');
    db.guardarRank('s1', '2026-10-28T20:00:00.000Z', { premier: 23940, faceitElo: null });
    db.guardarRank('s1', '2026-10-28T20:00:05.000Z', { premier: null, faceitElo: 2018 });
    assert.deepStrictEqual(db.ranksEntre(['s1'], null, null).get('s1').fim, { premier: 23940, faceitElo: 2018 });
});

test('linking a different Steam account forgets the old FACEIT account', () => {
    const db = abrirBD(':memory:');
    db.ligarJogador({ discordId: 'd1', steam64Id: 's1', nome: 'Ana' });
    db.marcarFaceit('s1', 'fid-1', '2026-10-28T20:00:00.000Z');
    db.ligarJogador({ discordId: 'd1', steam64Id: 's2', nome: 'Ana' });
    assert.strictEqual(db.jogador('d1').faceit_id, null);
});

test('sozinho: no other linked player on the same team in that match', () => {
    const db = abrirBD(':memory:');
    db.ligarJogador({ discordId: 'd1', steam64Id: 's1', nome: 'Ana' });
    db.ligarJogador({ discordId: 'd2', steam64Id: 's2', nome: 'Rui' });
    const partida = (id, steam64Id, team) => db.guardarPartida(
        { ...premier, id },
        { ...stats(premier, steam64Id), initial_team_number: team },
    );
    partida('sozinha', 's1', 2);
    partida('juntos', 's1', 2); partida('juntos', 's2', 2);
    partida('contra', 's1', 2); partida('contra', 's2', 3);
    // Old matches without team data: two linked players in the same match count as together
    partida('antiga', 's1', null); partida('antiga', 's2', null);
    // A player who isn't linked (e.g. removed with /remove) doesn't count as company
    partida('desligado', 's1', 2); partida('desligado', 's9', 2);
    const sozinho = Object.fromEntries(db.partidasDe(['s1'], null, null).map((p) => [p.match_id, p.sozinho]));
    assert.deepStrictEqual(sozinho, { sozinha: 1, juntos: 0, contra: 1, antiga: 0, desligado: 1 });
});

test('servidor keeps the role to mention in the report', () => {
    const db = abrirBD(':memory:');
    assert.strictEqual(db.servidor('g1').reportRoleId, null);
    db.guardarServidor('g1', { reportChannelId: 'c1', language: 'pt', reportEnabled: true, reportRoleId: 'r1' });
    assert.strictEqual(db.servidor('g1').reportRoleId, 'r1');
    db.guardarServidor('g1', { reportChannelId: 'c1', language: 'pt', reportEnabled: true, reportRoleId: null });
    assert.strictEqual(db.servidor('g1').reportRoleId, null);
});
