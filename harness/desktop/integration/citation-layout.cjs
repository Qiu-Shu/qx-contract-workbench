/* Same renderer-visible citation positions for desktop and saved-answer verification. */
(() => {
  'use strict';
  function safeUrl(value) {
    if (typeof value !== 'string' || /[\u0000-\u0020\u007f\\]/.test(value.trim())) return null;
    const input = value.trim();
    if (!/^https?:\/\//i.test(input) || /[\u0000-\u001f\u007f]/.test(value)) return null;
    const authority = input.match(/^https?:\/\/([^/?#]*)/i)?.[1];
    if (!authority || authority.includes('@')) return null;
    try {
      const parsed = new URL(input);
      if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname || parsed.username || parsed.password) return null;
      // Query order, duplicate parameters, version parameters and hash routes matter.
      return parsed.href;
    } catch { return null; }
  }

  const fixedToken=/^(?:KB:[a-f0-9-]{36}:\d+:[a-f0-9]{12}:[a-f0-9]{16}|(?:LAW|CASE):[a-f0-9]{64})$/;
  const mask=text=>text.replace(/[^\n]/g,' ');
  function visibleText(text, maskInlineCode = true) {
    // Preserve positions while masking code, including unfinished streaming fences.
    let fence = null;
    let value = text.split('\n').map(line => {
      const prose=line.replace(/^(?: {0,3}> ?)+/,'');
      const marker = /^ {0,3}(`{3,}|~{3,})/.exec(prose);
      if (fence) {
        if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && /^ {0,3}(`+|~+)\s*$/.test(prose)) fence = null;
        return ' '.repeat(line.length);
      }
      if (marker) { fence = marker[1]; return ' '.repeat(line.length); }
      if (/^( {4}|\t)/.test(prose)) return ' '.repeat(line.length);
      return line;
    }).join('\n');
    value = value.replace(/<!--(?:[\s\S]*?-->|[\s\S]*$)|<(pre|code|script|style)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi,mask);
    if (maskInlineCode) value = value.replace(/(`+)([\s\S]*?)\1(?!`)/g,(span,ticks,body,at,input)=>{
      if(ticks.length!==1||!fixedToken.test(body))return mask(span);
      const lineStart=input.lastIndexOf('\n',at-1)+1;
      const before=input.slice(lineStart,at);
      const nextBreak=input.indexOf('\n',at+span.length);
      const after=input.slice(at+span.length,nextBreak===-1?input.length:nextBreak);
      // An identifier typeset as code can label prose. Arbitrary code and format examples cannot.
      const precedingLines=input.slice(Math.max(0,lineStart-512),lineStart).trimEnd();
      const previous=precedingLines.slice(precedingLines.lastIndexOf('\n')+1);
      if(/(?:示例|举例|例如|样例|示范|\b(?:example|sample)\b)/i.test(before+after)||
          /(?:示例|举例|例如|样例|示范|example|sample)(?:如下)?[：:\s*]*$/i.test(previous))return mask(span);
      const eligible=/[。！？!?”」"]\s*[（(【]?\s*$/.test(before)||
        /(?:引用(?:编号)?(?:跟随原句)?|原句|引句|出处|来源|参见|依据)\s*[：（(【:]?\s*$/.test(before)||
        /^\s*>[ （(【]*$/.test(before)&&/^ {0,3}> ?\S/.test(previous)||
        /^\s*[）)】]?\s*(?:规定|载明|写明|原文为)?\s*[：:]?\s*[“「"]/.test(after);
      return eligible?' '+body+' ':mask(span);
    });
    return value;
  }

  function citationText(before,label,after,hasPrevious=false,hasNext=false) {
    const introducesQuote = /^\s*[)）】]?\s*(?:规定(?:如下)?|载明|写明|指出|原文(?:为)?)\s*[:：]?\s*[“「"]/;
    const preceding = !(hasPrevious && introducesQuote.test(before)) && /(?:“([^“”\n]+)”|「([^「」\n]+)」|"([^"\n]+)")\s*[。,，.]?\s*[(（【]?\s*$/.exec(before);
    const following = (!hasNext || introducesQuote.test(after)) && /^\s*[)）】]?\s*(?:规定(?:如下)?|载明|写明|指出|原文(?:为)?)?\s*[:：]?\s*(?:“([^“”\n]+)”|「([^「」\n]+)」|"([^"\n]+)")/.exec(after);
    const inLabel = [...new Set([...label.matchAll(/“([^”\n]+)”|「([^」\n]+)」|"([^"\n]+)"/g)].map(m=>m[1]??m[2]??m[3]))];
    const quotes = [...new Set([...inLabel,...[preceding,following].filter(Boolean).map(m=>m[1]??m[2]??m[3])])];
    const lead = (preceding ? before.slice(0,preceding.index) : before).trimEnd().replace(/[(（【]$/u,'').trimEnd();
    const nearby = lead.match(/[^。！？!?；;\n]+[。！？!?]?$/u)?.[0].trim() || '';
    const context = [nearby,label].filter(Boolean).join(' ');
    const sentence = [label,nearby].find(s=>s.length>=4 && /^[^“”「」"\n]+[。！？!?]$/u.test(s)) || '';
    return {quote:quotes.length===1 ? quotes[0] : '',context,sentence:quotes.length>1 ? '' : sentence};
  }

  function fixedQuotes(text,at,reference){
    const lineStart=text.lastIndexOf('\n',at-1)+1,breakAt=text.indexOf('\n',at+reference.length);
    const end=breakAt<0?text.length:breakAt;
    const before=text.slice(lineStart,at),after=text.slice(at+reference.length,end);
    const prev=/(?:“([^“”\n]+)”|「([^「」\n]+)」|"([^"\n]+)")\s*[。，.,]?\s*[【（(\[]?\s*$/.exec(before);
    const next=/^\s*[】）)\]]?\s*(?:规定|写明|载明|原文为)?\s*[:：]?\s*(?:“([^“”\n]+)”|「([^「」\n]+)」|"([^"\n]+)")/.exec(after);
    if(prev||next)return [prev,next].filter(Boolean).map(m=>m[1]??m[2]??m[3]);
    if(/(?:KB|LAW):/.test(before+after))return [];
    // Only a whole sentence directly preceding its label, or a single explicitly attributed
    // blockquote line. Never search the rest of the answer for a conveniently matching phrase.
    const sentence=before.trim().replace(/^> ?/,'').trim();
    if(/^[^|<>#*\x60]+[。！？!?]$/.test(sentence)&&/^\s*[。.)）】]?\s*$/.test(after))return [sentence];
    function block(line){
      const m=/^ {0,3}> ?(?!>)(.+?)\s*$/.exec(line);
      if(!m||/(?:KB|LAW):/.test(m[1])||m[1].includes('|'))return [];
      const q=m[1].trim();
      for(const [left,right] of [['“','”'],['「','」'],['"','"']]){
        if(q.startsWith(left)&&q.endsWith(right)&&q.length>2)return [q.slice(1,-1)];
      }
      return q?[q]:[];
    }
    if(/^\s*>\s*[(（【—-]*\s*(?:引用(?:编号)?|来源|出处)?\s*[:：]?\s*$/.test(before)&&
        /^\s*(?:[；;，,][^|<>]*|[）)】])?\s*$/.test(after)){
      const priorEnd=lineStart-1,priorStart=text.lastIndexOf('\n',priorEnd-1)+1;
      const earlier=text.slice(text.lastIndexOf('\n',priorStart-2)+1,priorStart-1);
      return /^\s*>/.test(earlier)&&priorStart>0?[]:block(text.slice(priorStart,priorEnd));
    }
    if(/(?:原句|引句|原文)[^。！？\n]*[(（【]\s*$/.test(before)&&
        /^\s*(?:[，,][^|<>）)]*)?[）)】]\s*[:：]\s*$/.test(after)){
      const following=/^\n(?:[ \t]*\r?\n)?([^\n]*)(?:\n([^\n]*))?/.exec(text.slice(end));
      return following&&!/^\s*>/.test(following[2]||'')?block(following[1]):[];
    }
    return [];
  }

  function explicitReferences(text,includeMalformed=false,includeCases=false) {
    let value = visibleText(text);
    const refs = [], boundaries = [], definitions = new Map();
    const add = (url, at, end, label='') => {
      const safe = safeUrl(url);
      const ref = safe ? {url:safe,at} : null;
      if (ref) refs.push(ref);
      boundaries.push({at,end,label,ref});
    };
    const addKb = (input, offset = 0, inLink = false, linkedLine) => {
      const tokens=includeMalformed?/(?<![A-Za-z0-9_:])(?:KB|LAW|CASE):[A-Za-z0-9_:-]+/g:/(?<![A-Za-z0-9_:])(?:KB:[0-9a-f-]{36}:\d+:[0-9a-f]{12}:[0-9a-f]{16}|(?:LAW|CASE):[0-9a-f]{64})(?![A-Za-z0-9_:])/g;
      for (const match of input.matchAll(tokens)){
        if(!includeCases&&match[0].startsWith('CASE:'))continue;
        const reference=match[0],at=offset+match.index,end=at+reference.length;
        const inline=text[at-1]==='`'&&text[end]==='`';
        const quotes=linkedLine&&input.trim()===reference
          ?fixedQuotes(linkedLine.before+reference+linkedLine.after,linkedLine.before.length,reference)
          :fixedQuotes(input,match.index,reference);
        refs.push({reference,at,inLink,quotes,...(quotes.length===1&&{quote:quotes[0]}),
          ...(inline&&{markupStart:at-1,markupEnd:end+1})});
      }
    };
    value = value.replace(/^ {0,3}\[([^\]\n]+)\]:\s*(<[^>\n]+>|\S+)(?:[^\n]*)$/gm, (match, label, target) => {
      definitions.set(label.trim().toLowerCase(), target.replace(/^<|>$/g, '')); return ' '.repeat(match.length);
    });
    const surrounding = value;
    // Consume complete balanced Markdown links/images. Titles are hidden metadata;
    // scanning their leftover text as bare URLs would fabricate answer citations.
    const masked = value.split('');
    const brackets = new Map(), openBrackets = [];
    for (let i=0; i<value.length; i++) {
      if (value[i] === '\\') i++;
      else if (value[i] === '[') openBrackets.push(i);
      else if (value[i] === ']' && openBrackets.length) brackets.set(openBrackets.pop(),i);
    }
    const closeBracket = start => brackets.get(start) ?? -1;
    const closeParenthesis = start => {
      let depth = 1, quote = '', angle = false;
      for (let i = start + 1; i < value.length; i++) {
        const char = value[i];
        if (char === '\\') { i++; continue; }
        if (quote) { if (char === quote) quote = ''; continue; }
        if (angle) { if (char === '>') angle = false; continue; }
        if ((char === '"' || char === "'") && /\s/.test(value[i - 1])) { quote = char; continue; }
        if (char === '<') { angle = true; continue; }
        if (char === '(') depth++;
        else if (char === ')' && --depth === 0) return i;
      }
      return -1;
    };
    for (let i = 0; i < value.length; i++) {
      if (value[i] !== '[' || (i > 0 && value[i - 1] === '\\')) continue;
      const endLabel = closeBracket(i);
      if (endLabel < 0) continue;
      const label = value.slice(i + 1, endLabel), image = i > 0 && value[i - 1] === '!';
      let end = endLabel, target, isLink = false;
      if (value[endLabel + 1] === '(') {
        end = closeParenthesis(endLabel + 1);
        if (end < 0) {
          // A malformed link is conservatively excluded, never partially mined.
          const newline = value.indexOf('\n', endLabel + 1);
          end = newline < 0 ? value.length - 1 : newline;
        } else {
          const destination = value.slice(endLabel + 2, end).trim();
          target = destination.startsWith('<') ? /^<([^>]*)>/.exec(destination)?.[1] : destination.split(/\s/)[0];
        }
        isLink = true;
      } else if (value[endLabel + 1] === '[') {
        const endReference = closeBracket(endLabel + 1);
        if (endReference >= 0) {
          end = endReference;
          target = definitions.get((value.slice(endLabel + 2, endReference) || label).trim().toLowerCase());
          isLink = true;
        }
      } else if (definitions.has(label.trim().toLowerCase())) {
        target = definitions.get(label.trim().toLowerCase()); isLink = true;
      }
      if (!isLink) continue;
      add(!image && target ? target.replace(/\\([!-\/:-@[-`{-~])/g,'$1').replace(/&amp;/gi,'&') : '',i,end+1,label);
      if (!image){
        const lineBreak=value.indexOf('\n',end+1);
        addKb(label,i+1,true,{before:value.slice(value.lastIndexOf('\n',i-1)+1,i),
          after:value.slice(end+1,lineBreak<0?value.length:lineBreak)});
      }
      masked.fill(' ', image ? i - 1 : i, end + 1);
      i = end;
    }
    value = masked.join('');
    // HTML attributes and unsafe protocol payloads do not constitute visible citations.
    value = value.replace(/<(?!https?:\/\/)[^>]*>/gi, match => ' '.repeat(match.length));
    value = value.replace(/\b(?:javascript|data|file|vbscript):[^\s<>]*/gi, match => ' '.repeat(match.length));
    const withoutUrls = value.split('');
    for (const match of value.matchAll(/https?:\/\/[^\s<>"'`\u3000。，、；：！？]+/gi)) {
      let candidate = match[0].replace(/[。，、；：！？,;.!?]+$/u, '');
      for (const [open, close] of [['(', ')'], ['[', ']'], ['{', '}'], ['（', '）']]) {
        while (candidate.endsWith(close) && candidate.split(close).length > candidate.split(open).length) candidate = candidate.slice(0, -1);
      }
      add(candidate, match.index, match.index+candidate.length);
      withoutUrls.fill(' ',match.index,match.index+match[0].length);
    }
    boundaries.sort((a,b)=>a.at-b.at);
    for (const [i,link] of boundaries.entries()) {
      if (!link.ref) continue;
      const lineStart=surrounding.lastIndexOf('\n',link.at-1)+1, nextLine=surrounding.indexOf('\n',link.end);
      const lineEnd=nextLine<0 ? surrounding.length : nextLine;
      const previous=boundaries[i-1], next=boundaries[i+1];
      const hasPrevious=!!previous && previous.end>=lineStart, hasNext=!!next && next.at<=lineEnd;
      const rendered = s=>s.replace(/\*\*|__/g,'');
      const details=citationText(rendered(surrounding.slice(hasPrevious ? previous.end : lineStart,link.at)),
        rendered(link.label),rendered(surrounding.slice(link.end,hasNext ? next.at : lineEnd)),hasPrevious,hasNext);
      if (details.quote) link.ref.quote=details.quote;
      else if (details.sentence) link.ref.sentence=details.sentence;
      if (details.context) link.ref.context=details.context;
    }
    // KB references are explicit versioned tokens; never infer them from titles or [1].
    addKb(withoutUrls.join(''));
    // Contract/Word quotations use the host's file: quote `location` form, also
    // in adjacent table cells. Only parse a visible, complete named citation.
    let offset = 0;
    for (const line of (text.includes(':chars:') ? visibleText(text, false).split('\n') : [])) {
      const cells = line.split(/(?<!\\)\|/);
      let cellOffset = 0;
      for (const [index, cell] of cells.entries()) {
        const locator = /`((?:word\/document\.xml:[^`\n]+|page:\d+(?::[^`\n]+)?):chars:\d+-\d+)`\s*$/.exec(cell);
        if (locator) {
          const labelText = cell.slice(0,locator.index).trim() || cells[index-1]?.trim() || '';
          const named = /^(?:>\s*)*(?:(?:[-+*]|\d+[.)])\s+)?(?:\*\*|`|《)?([^<>\[\]|`\n]+?\.(?:pdf|docx))(?:\*\*|`|》)?\s*[:：]\s*(.+)$/iu.exec(labelText);
          if (named) {
            const quote = named[2].trim().replace(/^\*\*(.+)\*\*$/, '$1').replace(/^“(.+)”$/, '$1');
            refs.push({material:true, label:named[1], quote, location:locator[1], at:offset+cellOffset+locator.index,
              citationContext:labelText+' '+locator[1]});
          }
        }
        cellOffset += cell.length+1;
      }
      offset += line.length+1;
    }
    return refs.sort((a, b) => a.at - b.at);
  }
  const layout=Object.freeze({safeUrl,citationText,explicitReferences,visibleText});
  if(typeof module==='object'&&module.exports)module.exports=layout;
  else window.qxCitationLayout=layout;
})();
