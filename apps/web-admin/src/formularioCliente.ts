import { normalizarTelefone, telefoneLegivel, type ClienteACompletar, type RevendedoraCandidata } from '@rota/shared';
import type { DadosDoCliente } from './api';

/**
 * As regras do formulário de completar dados (`CompletarDados.tsx`), fora do
 * componente para terem teste: as três erravam em silêncio e o erro só
 * aparecia no WhatsApp da pessoa errada ou no dossiê apagado.
 */

export interface CamposDoFormulario {
  telefone: string;
  observacoes: string;
}

/** Cliente que veio do ERP (id = código da revendedora), e não de um romaneio
 * fora da base (id = hash de 64): ele JÁ é a pessoa do cadastro. */
export function clienteDoErp(id: string): boolean {
  return /^\d{1,20}$/.test(id);
}

/** Como o formulário abre: telefone legível ("(82) 99999-1234", não "+5582…"). */
export function camposIniciais(c: Pick<ClienteACompletar, 'telefone' | 'observacoes'>): CamposDoFormulario {
  return { telefone: telefoneLegivel(c.telefone) ?? '', observacoes: c.observacoes };
}

/**
 * Troca a revendedora escolhida no "É ela" — ou desfaz a escolha (`nova`
 * null). O que a escolha ANTERIOR pôs no formulário sai com ela: trocar da A
 * (com telefone) para a B (sem) deixava o telefone da A ao lado do código da
 * B, e o aviso pelo WhatsApp ia para outra pessoa. O que o Admin digitou fica.
 *
 * `inicial` é para onde se volta: os campos de ANTES da primeira escolha (com
 * o que o Admin já tinha digitado), não os de quando o formulário abriu.
 */
export function trocarEscolhida(
  atual: CamposDoFormulario,
  inicial: CamposDoFormulario,
  anterior: RevendedoraCandidata | null,
  nova: RevendedoraCandidata | null,
): CamposDoFormulario {
  const telefoneDaAnterior = telefoneLegivel(anterior?.telefone);
  let telefone = telefoneDaAnterior && atual.telefone === telefoneDaAnterior ? inicial.telefone : atual.telefone;
  let observacoes =
    anterior?.referencia && atual.observacoes === anterior.referencia ? inicial.observacoes : atual.observacoes;
  if (nova) {
    if (nova.telefone) telefone = telefoneLegivel(nova.telefone) ?? nova.telefone;
    // A referência da base só preenche o VAZIO: o que já foi escrito aqui (ou
    // pelo motorista, no dossiê) conhece o lugar melhor que o cadastro.
    if (nova.referencia && !observacoes.trim()) observacoes = nova.referencia;
  }
  return { telefone, observacoes };
}

/**
 * O corpo do POST: só o que MUDOU desde que o formulário abriu. Mandar tudo
 * gravava de volta o texto que a tela leu ao abrir — ela fica aberta por
 * horas, e o "como chegar" que o motorista escreveu nesse meio-tempo sumia.
 * Corpo vazio é "não tenho mais dados" (só tira da lista).
 */
export function corpoDoFormulario(
  inicial: CamposDoFormulario,
  atual: CamposDoFormulario,
  escolhida: RevendedoraCandidata | null,
): DadosDoCliente {
  const corpo: DadosDoCliente = {};
  if (atual.telefone.trim() !== inicial.telefone.trim()) corpo.telefone = atual.telefone;
  if (atual.observacoes.trim() !== inicial.observacoes.trim()) corpo.observacoes = atual.observacoes;
  if (escolhida) {
    corpo.codigo = escolhida.codigo;
    // Papel vazio na base não apaga o que o cliente já tinha.
    if (escolhida.papel) corpo.papel = escolhida.papel;
  }
  return corpo;
}

/** O mesmo número, escrito de um jeito ou de outro ("+5582…" e "(82) …"). */
function mesmoTelefone(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const chave = (t: string) => normalizarTelefone(t) ?? t.replace(/\D/g, '');
  return chave(a) === chave(b);
}

/**
 * O corpo do "Não é ela — desligar". Mandar só `{ codigo: null }` desfazia a
 * ligação e deixava no cliente o que o "É ela" tinha copiado da homônima: o
 * telefone (o aviso de chegada e o recibo pelo WhatsApp seguiam indo para
 * OUTRA pessoa), a referência dela como "como chegar" e o papel dela. E o
 * servidor devolve o cliente à lista de completar: o formulário reabria
 * preenchido com o dado da outra pessoa, com cara de dado legítimo.
 *
 * Só sai o que é IGUAL ao da revendedora desligada: o telefone e a referência
 * que o Admin pôs à mão (diferentes dos dela) são dele e ficam; o que está
 * digitado no formulário e não foi salvo vai junto, em vez de sumir com ele.
 * Papel salvo desconhecido (`undefined`) não é tocado.
 */
export function corpoDoDesligar(
  inicial: CamposDoFormulario,
  atual: CamposDoFormulario,
  salvo: { telefone: string | null; observacoes: string; papel?: string | null },
  desligada: Pick<RevendedoraCandidata, 'telefone' | 'referencia' | 'papel'> | null,
): DadosDoCliente {
  const corpo: DadosDoCliente = { ...corpoDoFormulario(inicial, atual, null), codigo: null };
  if (!desligada) return corpo;
  if (corpo.telefone === undefined && mesmoTelefone(salvo.telefone, desligada.telefone)) corpo.telefone = '';
  const referencia = desligada.referencia?.trim();
  if (corpo.observacoes === undefined && referencia && salvo.observacoes.trim() === referencia) {
    corpo.observacoes = '';
  }
  const papel = desligada.papel?.trim();
  if (papel && salvo.papel?.trim() === papel) corpo.papel = null;
  return corpo;
}

/** Algo digitado ou escolhido que ainda não foi salvo? */
export function formularioAlterado(
  inicial: CamposDoFormulario,
  atual: CamposDoFormulario,
  escolhida: RevendedoraCandidata | null,
): boolean {
  return Object.keys(corpoDoFormulario(inicial, atual, escolhida)).length > 0;
}

/** O que a tela da importação diz depois de salvar — o que foi gravado de fato. */
export function resumoDoSalvo(corpo: DadosDoCliente, telefoneFinal: string | null): string {
  if (Object.keys(corpo).length === 0) {
    return 'sem mais dados — a entrega segue com o nome e o endereço da folha.';
  }
  const partes: string[] = [];
  if (corpo.telefone !== undefined) {
    partes.push(telefoneFinal ? `telefone ${telefoneLegivel(telefoneFinal)}` : 'telefone apagado');
  }
  if (corpo.observacoes !== undefined) partes.push(corpo.observacoes.trim() ? 'referência' : 'referência apagada');
  if (corpo.papel === null) partes.push('papel apagado');
  if (corpo.codigo) partes.push(`ligado ao cód. ${corpo.codigo}`);
  // Só o desligar: o resumo saía " — salvo.", sem dizer o que foi feito.
  if (corpo.codigo === null) partes.push('desligado da revendedora');
  return `${partes.join(', ')} — salvo.`;
}
