const MIN_SEGMENT_CHARS = 10;

// Bug real reportado pelo mantenedor (2026-07-16, anúncio "A CENSURA", tela
// /gestao/importacao → Importar texto): template da comunidade usa "▬▬▬" como
// separador visual DENTRO de um único anúncio (entre "Sinopse" e "Inscrições"),
// não como divisor entre dois anúncios. Tratar qualquer "▬▬▬" como fronteira de
// segmento cortava o anúncio em 2 drafts — um sem o campo de contato (ficou na
// metade descartada), outro cujo único conteúdo era a linha de inscrição (virava
// título via fallback body.split('\n')[0]). "-=*" nunca teve esse relato porque
// não é usado como decoração inline pelos templates reais vistos até agora —
// mantido sem a guarda abaixo para não alterar comportamento já coberto por teste.
// Guarda: só é fronteira real de anúncio quando o texto GRUDADO logo após o
// separador começa com um rótulo típico de início de anúncio novo.
const NEW_ANNOUNCEMENT_START_RE = /^\s*(?:t[ií]tulo|mesa|sistema)\s*[:：]/i;

// Template com bullet "» Título:"/"» Sistema:" (spec 108 §7.2). Um "▬▬▬" seguido
// de "» Sistema:" é campo do MESMO anúncio ("» Título da mesa" → "▬▬▬" →
// "» Sistema"), então o bullet só abre anúncio novo quando o acumulado já tem o
// campo que ele repete: "» Título" pede título ou sistema no acumulado; "» Sistema"
// pede sistema.
const BULLET_FIELD_START_RE = /^\s*»\s*(t[ií]tulo(?:\s+da\s+mesa)?|sistema)\s*[:：]/i;
const ACC_TITLE_OR_SYSTEM_RE = /(?:^|\n)\s*»?\s*(?:t[ií]tulo(?:\s+da\s+mesa)?|sistema)\s*[:：]/i;
const ACC_SYSTEM_RE = /(?:^|\n)\s*»?\s*sistema\s*[:：]/i;

function bulletStartsNew(part: string, accumulated: string): boolean {
  const match = part.match(BULLET_FIELD_START_RE);
  if (!match) return false;
  return match[1].toLowerCase().startsWith('sistema') ? ACC_SYSTEM_RE.test(accumulated) : ACC_TITLE_OR_SYSTEM_RE.test(accumulated);
}

// Captura o tipo de separador em cada split point (grupo 1 = "-=*", grupo 2 =
// "▬") pra decidir o merge por tipo — achado de review (Codex, PR #172): um
// regex único sem essa distinção tratava "---"/"==="/"***" com a mesma guarda
// de "▬", mesclando indevidamente anúncios reais separados por eles quando o
// próximo começava com nome de campanha/"Jogo:"/heading em vez de "Título:".
const SEPARATOR_SPLIT_RE = /\r?\n\s*(?:([-=*]{3,})|([▬]{3,}))\s*\r?\n/;

function splitBySeparators(rawText: string): string[] {
  const parts: string[] = [];
  const separatorTypes: Array<'dash' | 'block'> = [];
  let rest = rawText;
  let match: RegExpMatchArray | null;
  while ((match = rest.match(SEPARATOR_SPLIT_RE))) {
    parts.push(rest.slice(0, match.index));
    separatorTypes.push(match[1] ? 'dash' : 'block');
    rest = rest.slice((match.index ?? 0) + match[0].length);
  }
  parts.push(rest);
  // Guarda de tipo antes do laço (barreira de js/loop-bound-injection: doc da query
  // pede checar que o objeto é array). `parts` é sempre array aqui; não muda resultado.
  if (!Array.isArray(parts)) return [];

  if (parts.length <= 1) return parts.map((s) => s.trim()).filter((s) => s.length >= MIN_SEGMENT_CHARS);

  // "-=*" sempre foi fronteira real de anúncio (comportamento já coberto por
  // teste). "▬" só é fronteira quando o texto seguinte começa com rótulo
  // típico de início de anúncio novo — senão é decoração inline (bug real,
  // ver comentário acima da regex).
  const merged: string[] = [parts[0]];
  for (let i = 1; i < parts.length; i++) {
    const isDashSeparator = separatorTypes[i - 1] === 'dash';
    const accumulated = merged[merged.length - 1];
    const startsNew = BULLET_FIELD_START_RE.test(parts[i])
      ? bulletStartsNew(parts[i], accumulated)
      : NEW_ANNOUNCEMENT_START_RE.test(parts[i]);
    if (isDashSeparator || startsNew) {
      merged.push(parts[i]);
    } else {
      merged[merged.length - 1] = `${merged[merged.length - 1]}\n${parts[i]}`;
    }
  }
  return merged.map((s) => s.trim()).filter((s) => s.length >= MIN_SEGMENT_CHARS);
}

function splitByHeaders(rawText: string): string[] {
  // Somente marcadores que indicam com seguranca o inicio de outro anuncio.
  // Campos internos como "Sistema:" e "Jogo:" nao podem causar split.
  const headerPattern = /(?:\r?\n)(?=(?:T[ií]tulo(?:[ \t]+da[ \t]+mesa)?|Mesa|#[^\n]+|»[ \t]*(?:t[ií]tulo(?:[ \t]+da[ \t]+mesa)?|sistema))\s*[:：])/i;
  const pieces = rawText.split(headerPattern);
  // Bullet "» Título/Sistema" só separa quando o acumulado já tem o campo (ver bulletStartsNew).
  const merged: string[] = [];
  for (const piece of pieces) {
    const last = merged.length - 1;
    if (last >= 0 && BULLET_FIELD_START_RE.test(piece) && !bulletStartsNew(piece, merged[last] ?? '')) {
      merged[last] = `${merged[last]}\n${piece}`;
    } else {
      merged.push(piece);
    }
  }
  return merged.map((s) => s.trim()).filter((s) => s.length >= MIN_SEGMENT_CHARS);
}

// Achado real (spec 079, 2026-07-16): mantenedor colou histórico inteiro de
// canal Discord (múltiplos anúncios de autores diferentes numa cola só, não
// um anúncio isolado). Cada mensagem no export copiado do cliente Discord tem
// uma linha de cabeçalho de autor no formato "Nome [tag], Ícone de cargo,
// <nome do cargo> — <timestamp>". Sem tratar isso como fronteira,
// `splitBySeparators`/`splitByHeaders` juntavam 22 anúncios reais em só 2
// segmentos (linhas de header viravam texto solto que quebrava o parser de
// label). A linha de header inteira é removida do resultado — é metadado do
// chat export, não conteúdo do anúncio.
//
// Achado real (fixture completa de 1030 linhas/32 anúncios, teste no disco
// D:\texto_colado.txt) + correção de princípio (o produto lida com texto de
// comunidades/templates infinitamente variados — qualquer lista fechada de
// valores "conhecidos" aqui é um bug latente pro próximo template real que
// aparecer, não só um detalhe deste dataset):
// 1. Nome do cargo (era hardcoded "Narradores") é config livre por servidor
//    Discord — a mesma fixture já tem "Narradores" E "Aventureiros". O
//    marcador fixo real é só "Ícone de cargo," + " — " + timestamp; o nome
//    do cargo entre eles é sempre capturado como `.+`, nunca uma lista fixa.
// 2. Timestamp também não é só "HH:MM" nu — o cliente Discord mostra
//    "Ontem às HH:MM"/"Hoje às HH:MM" pra mensagens de dias anteriores, e
//    "DD/MM/AAAA às HH:MM" pra mais antigas. Modelado como "qualquer texto
//    até o HH:MM final" em vez de enumerar os prefixos conhecidos — mesma
//    lógica: o formato de prefixo de data é decisão do cliente Discord/locale
//    do usuário, não uma lista fechada que este parser deva memorizar.
// Spec 108 §7.2/R3: cabeçalho de mensagem do Discord, com ou sem "Ícone de cargo,".
// Alternativa 1 (com cargo): grupo 1 = nome, qualquer forma. Alternativa 2 (sem
// cargo): grupo 2 = nome curto, sem ":" nem ",", e que não comece com palavra de
// agenda ("Sexta — 20:00" numa linha de horário NÃO é autor, senão parte o anúncio
// e some com o horário). A linha inteira é casada.
// Plurais ("Sextas", "Sábados") e abreviações ("Seg", "Qui") também são palavras de agenda.
const AGENDA_WORD_RE = '(?:dias?|hor[aá]rios?|in[ií]cio|sess(?:[ãaõo]es?|[ãa]o)|sextas?(?:-feiras?)?|s[aá]bados?|domingos?|segundas?(?:-feiras?)?|ter[cç]as?(?:-feiras?)?|quartas?(?:-feiras?)?|quintas?(?:-feiras?)?|seg|ter|qua|qui|sex|s[aá]b|dom|a definir|flex[ií]vel|data)';
// Sem quantificador aninhado sobre espaço: o nome do cargo começa e termina em não-espaço.
// Com a versão antiga, uma linha com muitos espaços antes de "—" custava O(n²) (ReDoS, CodeQL/Greptile).
const AUTHOR_HEADER_RE = new RegExp(
  `^[ \\t]*(?:(?:([^\\s—:,](?:[^\\n—:,]*[^\\s—:,])?)[ \\t]*,?[ \\t]*)?Ícone de cargo,[^\\n—]*|(?!${AGENDA_WORD_RE}(?=[ \\t,—\\r]|$))([^\\s—:,][^\\n—:,]{0,39}))[ \\t]*,?[ \\t]*—[^\\n—]*?\\d{1,2}:\\d{2}[ \\t\\r]*$`,
  'gimu',
);

// Nome do autor sem as tags "[...]" do Discord. Vazio vira null.
function authorOf(header: RegExpMatchArray): string | null {
  const name = (header[1] ?? header[2] ?? '').replace(/\[[^\]]*\]/g, '').replace(/\s+/g, ' ').trim();
  return name || null;
}

// Rodapé de bot (Dyno) copiado junto com cada anúncio: "Dyno", "APP", linha
// " — HH:MM", "Postagem de mesa" e as linhas de instrução ▬/⚠. Não é conteúdo.
const BOT_FOOTER_RE = /^Dyno[ \t]*\r?\n(?:APP[ \t]*\r?\n)?[^\n]*—[^\n]*\r?\n(?:Postagem de mesa[ \t]*(?:\r?\n|$))?(?:[▬⚠][^\n]*(?:\r?\n|$))*/gmu;

function stripBotFooters(rawText: string): string {
  return rawText.replace(BOT_FOOTER_RE, '');
}

// Cada cabeçalho de autor é uma mensagem do Discord: o corpo vai até o próximo
// cabeçalho e o autor vai junto. O horário do cabeçalho não entra em lugar nenhum.
function blocksFromAuthorHeaders(text: string, headers: RegExpMatchArray[]): AnnouncementBlock[] {
  const blocks: AnnouncementBlock[] = [];
  // Achado de review (CodeRabbit, PR #172): texto antes do primeiro autor (export
  // cortado no meio, ou contexto colado) não pode ser descartado; o filtro de
  // MIN_SEGMENT_CHARS descarta só lixo/vazio.
  const preamble = text.slice(0, headers[0].index).trim();
  if (preamble.length >= MIN_SEGMENT_CHARS) blocks.push({ authorName: null, text: preamble });

  headers.forEach((header, i) => {
    const start = (header.index ?? 0) + header[0].length;
    const end = headers[i + 1]?.index ?? text.length;
    const body = text.slice(start, end).trim();
    if (body.length >= MIN_SEGMENT_CHARS) blocks.push({ authorName: authorOf(header), text: body });
  });
  return blocks;
}

// Achado real (fixture completa, 33 anúncios): o cliente Discord injeta uma
// linha "Imagem" sozinha (sem decoração) no export de texto quando a
// mensagem original tinha um anexo de imagem — é placeholder de attachment
// do export, aparece em ~30 dos 33 anúncios reais da fixture, sempre logo
// antes do header do próximo autor ou no fim do texto. Diferente de um LABEL
// real de template como "▬ Imagem ▬" (que É conteúdo do anúncio, algum
// template usa isso como campo — visto na própria fixture, linha 143) — a
// distinção é decoração: só a linha *sem* qualquer marcador (bullet/▬/emoji)
// e cujo conteúdo é EXATAMENTE a palavra "Imagem" é ruído de export a
// remover. Qualquer variação com decoração ao redor é tratada como
// label/conteúdo real do template (mesmo princípio de não hardcodar demais:
// aqui a distinção é estrutural — literal do client Discord — não uma lista
// de templates conhecidos).
const IMAGE_ATTACHMENT_PLACEHOLDER_RE = /^Imagem$/gm;

function stripImageAttachmentPlaceholders(rawText: string): string {
  return rawText.replace(IMAGE_ATTACHMENT_PLACEHOLDER_RE, '').trim();
}

export type AnnouncementBlock = { authorName: string | null; text: string };

// Único segmentador do import de texto (adaptador antes do motor). Devolve cada
// anúncio com o autor do cabeçalho que o precede; o texto não traz cabeçalho nem rodapé.
export function segmentAnnouncementBlocks(rawText: string): AnnouncementBlock[] {
  // NFKC antes de qualquer regra: "𝒅𝒐 𝒊𝒏𝒇𝒆𝒓𝒏𝒐" e "ℭ" viram texto comum para o parser.
  const trimmedRaw = rawText.normalize('NFKC').trim();
  if (!trimmedRaw) return [];

  // Removido antes de QUALQUER estratégia de split rodar — é ruído de export
  // do client Discord (placeholder de attachment), não conteúdo de anúncio
  // nem fronteira de segmento; nenhuma das estratégias abaixo deveria vê-lo.
  const trimmed = stripBotFooters(stripImageAttachmentPlaceholders(trimmedRaw)).trim();
  if (!trimmed) return [];

  const headers = [...trimmed.matchAll(AUTHOR_HEADER_RE)];
  if (headers.length > 1) {
    const byAuthorHeader = blocksFromAuthorHeaders(trimmed, headers);
    if (byAuthorHeader.length > 1) return byAuthorHeader;
  }

  // Colar UMA mensagem só (1 header) cai aqui sem o header no texto: como o
  // parseTextForPreview só usa o primeiro bloco, o metadado de autor vazava pro
  // início do anúncio e contaminava o parser (achado de review, Codex PR #172).
  const authorName = headers[0] ? authorOf(headers[0]) : null;
  const withoutHeaders = trimmed.replace(AUTHOR_HEADER_RE, '').trim();
  let texts = splitBySeparators(withoutHeaders);
  if (texts.length <= 1) texts = splitByHeaders(withoutHeaders);
  if (texts.length <= 1) texts = [withoutHeaders].filter((s) => s.length >= MIN_SEGMENT_CHARS);
  return texts.map((text) => ({ authorName, text }));
}

export function segmentAnnouncements(rawText: string): string[] {
  return segmentAnnouncementBlocks(rawText).map((block) => block.text);
}
