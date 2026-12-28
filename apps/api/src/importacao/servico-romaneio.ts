import {
  enderecosDivergem,
  validarPedidoDigitado,
  type CampoDoPedidoDigitado,
  type RelatorioImportacao,
} from '@rota/shared';
import { chaveDeRevendedora, codigoNoNome, criarCasador } from './casamento.js';
import { enderecoDeBloco, type LinhaPlanilha } from './planilha.js';
import {
  MOTORISTAS_CONHECIDOS,
  blocoDoRomaneio,
  codCdDoMotorista,
  lerRomaneio,
  type Romaneio,
} from './romaneio.js';
import { cdDoCodCd, codCdDoCd, importarLinhas, relatorioVazio } from './servico-planilha.js';
import { clienteACompletar } from './dados-cliente.js';
import { segurarProntosEAvisar } from './servico.js';
import type { Repositorio } from '../db/repositorio.js';

/**
 * Importação pelos ROMANEIOS em PDF do Boticário (26/10/2026). Cada linha da
 * folha vira uma `LinhaPlanilha` e segue pelo MESMO miolo da planilha do ERP
 * (`importarLinhas`): pedido repetido é ignorado, cliente novo é criado, ponto
 * vencido abre revisão na aba Decisões, sem ponto entra na fila da localização.
 *
 * O que o romaneio NÃO tem, e como cada falta foi resolvida:
 * - código da revendedora → casado pelo nome no cadastro (`casamento.ts`);
 * - CD → pelo motorista da folha (`codCdDoMotorista`), regra do usuário;
 * - cancelado / retirada / "entregue no ERP" → não existem aqui: todo pedido
 *   da folha vai para entrega (afirmação do usuário);
 * - peso e volume → 1 volume por pedido (a folha conta "N pacotes", um por
 *   linha), sem peso;
 * - data → a que o navegador imprime no topo da folha; sem ela, a da
 *   importação. Com a hora da importação, a folha ESQUECIDA de anteontem
 *   soltada depois da de hoje passava por "mais nova" e o endereço regredia.
 */
export async function importarRomaneios(
  arquivos: Array<{ nome: string; conteudo: Uint8Array }>,
  repo: Repositorio,
  /** O CD que o operador escolheu para as folhas SEM motorista desta remessa. */
  opcoes: { cdSemMotorista?: string; cdPermitido?: string | null } = {},
): Promise<RelatorioImportacao> {
  const relatorio = relatorioVazio();
  const lidos: Array<{ romaneio: Romaneio; codCd: string }> = [];
  for (const arquivo of arquivos) {
    const leitura = await lerRomaneio(arquivo.conteudo);
    if (!leitura.ok) {
      relatorio.total += 1;
      relatorio.rejeitados.push({ arquivo: arquivo.nome, motivo: leitura.motivo });
      continue;
    }
    const cd = cdDoRomaneio(leitura.romaneio.motorista, opcoes.cdSemMotorista);
    if (!cd.ok) {
      relatorio.total += 1;
      relatorio.rejeitados.push({ arquivo: arquivo.nome, motivo: cd.motivo });
      if (cd.semMotorista) {
        relatorio.romaneiosSemMotorista = [
          ...(relatorio.romaneiosSemMotorista ?? []),
          { arquivo: arquivo.nome, rota: leitura.romaneio.rota, pacotes: leitura.romaneio.quantidade },
        ];
      }
      continue;
    }
    // Folha do outro CD, com conta de um CD só: nada dela entra, nem as linhas
    // recusadas viram motivo na tela (trazem o nome da destinatária).
    if (opcoes.cdPermitido && cdDoCodCd(cd.codCd) !== opcoes.cdPermitido) {
      const linhas = leitura.romaneio.linhas.length + (leitura.romaneio.recusadas?.length ?? 0);
      relatorio.total += linhas;
      relatorio.foraDoCd = (relatorio.foraDoCd ?? 0) + linhas;
      continue;
    }
    lidos.push({ romaneio: leitura.romaneio, codCd: cd.codCd });
  }
  if (lidos.length > 0) await importarRomaneiosLidos(lidos, repo, relatorio);
  return relatorio;
}

/**
 * De qual CD sai a folha. O motorista impresso manda (regra do usuário, 26/10).
 * Em BRANCO — a plataforma imprime antes de atribuir o motorista — vale o CD
 * que o OPERADOR escolheu no painel; sem escolha, a folha volta marcada para o
 * painel perguntar. Nunca palpite pela cidade: mercadoria de Palmeira montada
 * a partir de Penedo é caminhão no lugar errado. Nome PREENCHIDO e
 * desconhecido continua recusado mesmo com CD escolhido: é motorista novo (a
 * tabela precisa dele) ou leitura errada da folha — não um campo vazio.
 */
export function cdDoRomaneio(
  motorista: string,
  cdSemMotorista: string | undefined,
): { ok: true; codCd: string } | { ok: false; motivo: string; semMotorista: boolean } {
  if (motorista.trim() !== '') {
    const codCd = codCdDoMotorista(motorista);
    if (codCd) return { ok: true, codCd };
    return {
      ok: false,
      semMotorista: false,
      motivo:
        `motorista "${motorista}" sem CD definido — o CD sai do motorista (${MOTORISTAS_CONHECIDOS}). ` +
        'Nada deste romaneio foi importado.',
    };
  }
  if (cdSemMotorista !== undefined) {
    const codCd = codCdDoCd(cdSemMotorista);
    if (codCd) return { ok: true, codCd };
    return {
      ok: false,
      semMotorista: false,
      motivo: `romaneio sem motorista e CD escolhido '${cdSemMotorista}' não cadastrado. Nada deste romaneio foi importado.`,
    };
  }
  return {
    ok: false,
    semMotorista: true,
    motivo:
      'romaneio sem motorista ("Motorista:" em branco na folha) — o CD sai do motorista. ' +
      'Escolha no painel de qual CD sai a carga, ou imprima a folha de novo com o motorista. ' +
      'Nada deste romaneio foi importado.',
  };
}

export type ResultadoDigitado =
  | { ok: true; relatorio: RelatorioImportacao }
  | { ok: false; status: number; erro: string; erros?: Partial<Record<CampoDoPedidoDigitado, string>> };

/**
 * Pedido DIGITADO à mão no painel: as colunas da linha da folha, e o CD. Vira
 * uma folha de uma linha e passa pelo mesmo miolo do PDF — o mesmo leitor do
 * endereço, o mesmo casamento com a base, o mesmo dedupe. Digitar não cria
 * atalho: o que o romaneio não deixaria entrar, isto também não deixa.
 */
export async function importarPedidoDigitado(
  repo: Repositorio,
  corpo: unknown,
  uid: string,
  cdPermitido: string | null = null,
): Promise<ResultadoDigitado> {
  const v = validarPedidoDigitado(corpo);
  if (!v.ok) return { ok: false, status: 400, erro: 'Confira os campos do pedido.', erros: v.erros };
  const { cdId, ...linha } = v.pedido;
  const codCd = codCdDoCd(cdId);
  if (!codCd) return { ok: false, status: 400, erro: `CD '${cdId}' não cadastrado.`, erros: { cdId: 'CD não cadastrado.' } };
  if (cdPermitido && cdId !== cdPermitido) {
    return { ok: false, status: 403, erro: 'Esta conta só digita pedido do CD dela.', erros: { cdId: 'CD de outra conta.' } };
  }
  const relatorio = relatorioVazio();
  await importarRomaneiosLidos(
    [{ romaneio: { rota: '', motorista: '', quantidade: null, linhas: [linha] }, codCd, digitadoPor: uid }],
    repo,
    relatorio,
  );
  // O fim que a rota de importação faz para as outras origens.
  await segurarProntosEAvisar(repo, relatorio, cdPermitido);
  return { ok: true, relatorio };
}

/** A parte depois da leitura do PDF — separada para o teste não depender de
 * um PDF de verdade (o romaneio real tem dados pessoais e não vai para o git). */
export async function importarRomaneiosLidos(
  /** `digitadoPor`: a "folha" é a linha que o Admin digitou (uid dele) — não
   * conta como romaneio, e o pedido guarda quem a digitou. */
  lidos: Array<{ romaneio: Romaneio; codCd: string; digitadoPor?: string }>,
  repo: Repositorio,
  relatorio: RelatorioImportacao,
): Promise<void> {
  // Candidatas: os clientes (coleção pequena — só quem já teve pedido) e, do
  // cadastro guardado, SÓ as revendedoras com o nome+cidade de alguma linha
  // destas folhas (ou com o código colado no nome). O cadastro completo tem 40
  // mil pessoas; ler tudo a cada romaneio seria 40 mil leituras por folha.
  const todas = lidos.flatMap((l) => l.romaneio.linhas);
  const [clientes, porChave, porCodigo] = await Promise.all([
    repo.listarClientes(),
    repo.revendedorasPorChaves(todas.map((l) => chaveDeRevendedora(l.nome, l.cidade))),
    repo.revendedorasPorIds(todas.map((l) => codigoNoNome(l.nome)).filter((c): c is string => c !== null)),
  ]);
  const doCadastro = new Map([...porChave, ...porCodigo].map((r) => [r.id, r]));
  const clientePorId = new Map(clientes.map((c) => [c.id, c]));
  const casar = criarCasador([
    // Clientes primeiro: o nome e o endereço que valem são os daqui.
    ...clientes.map((c) => ({ ...c, ehCliente: true })),
    ...[...doCadastro.values()].map((r) => ({ id: r.id, nome: r.nome, enderecoFiscal: r.endereco, papel: r.papel })),
  ]);
  const agora = agoraEmMaceio();
  const linhas: LinhaPlanilha[] = [];
  /** Cliente do romaneio que agora casou com a base (id ≠ código): fica ligado. */
  const passaramABase = new Map<string, string>();

  for (const { romaneio, codCd, digitadoPor } of lidos) {
    const digitado = digitadoPor ? { por: digitadoPor, em: agora } : undefined;
    if (digitado) {
      relatorio.digitados = (relatorio.digitados ?? 0) + romaneio.linhas.length;
    } else {
      relatorio.romaneios = (relatorio.romaneios ?? 0) + 1;
      relatorio.folhas = [
        ...(relatorio.folhas ?? []),
        // O número impresso na folha: é com ele que o Admin confere o lote. As
        // linhas aceitas deixavam de fora as recusadas, e o total não batia.
        {
          rota: romaneio.rota,
          motorista: romaneio.motorista,
          pacotes: romaneio.quantidade ?? romaneio.linhas.length + (romaneio.recusadas?.length ?? 0),
        },
      ];
    }
    // Data no futuro (relógio errado no PC que imprimiu) não vale: virava o
    // `enderecoDe` do cliente, e até ela passar nenhuma folha mais nova
    // conseguia corrigir o endereço.
    const emitidoEm = romaneio.impressoEm && romaneio.impressoEm <= agora ? romaneio.impressoEm : agora;
    for (const motivo of romaneio.recusadas ?? []) {
      relatorio.total += 1;
      relatorio.rejeitados.push({ arquivo: `romaneio ${romaneio.rota}`, motivo });
    }
    // A folha diz quantos pacotes leva: se a leitura achou outro número de
    // linhas, alguma ficou para trás (ou sobrou) — e ninguém perceberia.
    const lidas = romaneio.linhas.length + (romaneio.recusadas?.length ?? 0);
    if (romaneio.quantidade !== null && romaneio.quantidade !== lidas) {
      relatorio.alertas.push({
        clienteId: '',
        nome: `Romaneio ${romaneio.rota}`,
        mensagem: `A folha diz ${romaneio.quantidade} pacote(s), mas foram lidas ${lidas} linha(s). Confira o PDF contra a aba Pedidos.`,
      });
    }
    for (const l of romaneio.linhas) {
      const bloco = blocoDoRomaneio(l);
      const c = casar({
        nome: l.nome,
        cidade: bloco.cidade,
        logradouro: bloco.logradouro,
        numero: bloco.complemento,
        doSite: l.pedido.includes('-'),
      });
      if (!c.noCadastro) relatorio.semCadastro = (relatorio.semCadastro ?? 0) + 1;
      // O que só a base tem: telefone, papel e o GPS digitado. Cliente NOVO
      // nasce com eles; o que já existe só ganha o que lhe FALTA — senão cada
      // romaneio trocava o telefone que o Admin corrigiu pelo da base, e o
      // papel atual pelo do cadastro de 2025.
      const r = c.noCadastro ? doCadastro.get(c.codigo) : undefined;
      const existente = clientePorId.get(c.id);
      if (c.noCadastro && c.id !== c.codigo && existente?.codigoErp !== c.codigo) passaramABase.set(c.id, c.codigo);
      // O GPS da base é da casa da BASE: com o endereço da folha diferente
      // (mudou), o pin velho entrava como ponto exato no endereço novo — o
      // motorista ia à porta errada com cara de certa.
      const pin = r?.pin && !enderecosDivergem(r.endereco, enderecoDeBloco(bloco)) ? r.pin : null;
      linhas.push({
        codigoPedido: l.pedido,
        notaFiscal: l.notaFiscal,
        pessoa: c.id,
        nome: c.nome,
        papel: existente?.papel ? null : (r?.papel ?? null),
        quantidadeMateriais: 0,
        valor: 0,
        tipoEntrega: 'rota',
        tipoEntregaBruto: 'romaneio',
        cancelada: false,
        entregueNoErp: false,
        dataEntrega: null,
        enderecoCadastro: bloco,
        enderecoEntrega: bloco,
        // Null = não mexe: `importarLinhas` nunca apaga o telefone que existe.
        // Nem repõe o que o Admin APAGOU por estar errado.
        telefone: existente?.telefone || existente?.telefoneApagado ? null : (r?.telefone ?? null),
        estrutura: null,
        codCd,
        lote: null,
        volumes: 1,
        pesoBrutoKg: 0,
        emitidoEm,
        ...(digitado ? { digitado } : { romaneio: romaneio.rota }),
        pin,
        foraDoCadastro: !c.noCadastro,
      });
    }
  }

  await importarLinhas(linhas, repo, relatorio, { clientesExistentes: clientes });

  // Quem veio fora da base e agora casou com ela (entrou nos pedidos do ano,
  // ou no cadastro) passa a ser dela: sem a ligação, mudando de porta o
  // vínculo se perdia; e continuava na lista de "completar dados".
  if (passaramABase.size > 0) {
    await repo.gravarEmLote(
      [...passaramABase].map(([id, codigo]) => ({
        colecao: 'clientes' as const,
        id,
        dados: { codigoErp: codigo, documentoMascarado: `cód. ${codigo}`, completarDados: false },
        merge: true,
      })),
    );
  }

  // Quem entrou fora da base e ainda espera dados: o cliente recém-criado, ou
  // o de um romaneio anterior que ninguém completou. Lido DEPOIS de gravar —
  // o que o Admin já completou (ou dispensou) não volta para a lista.
  const idsFora = [...new Set(linhas.filter((l) => l.foraDoCadastro).map((l) => l.pessoa))];
  const aCompletar = (await repo.clientesPorIds(idsFora)).filter((c) => c.completarDados);
  if (aCompletar.length > 0) {
    relatorio.clientesACompletar = aCompletar.map(clienteACompletar);
    relatorio.alertas.push({
      clienteId: '',
      nome: 'Fora da base de revendedoras',
      // Informativo, não pendência: os pedidos entraram e vão para a rota.
      mensagem:
        `${aCompletar.length} destinatária(s) não estão na base de revendedoras e entraram só com o que a folha traz (nome e endereço). ` +
        'Complete o telefone e a referência logo abaixo — ou depois, na aba Clientes. Pedido do site (Consumidor Final) é sempre assim.',
    });
  }
}

/** Agora, no fuso da operação e no mesmo formato das datas da planilha
 * (`…T00:00:00-03:00`) — a comparação de "endereço mais novo" é por texto. */
function agoraEmMaceio(): string {
  return new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 19) + '-03:00';
}
