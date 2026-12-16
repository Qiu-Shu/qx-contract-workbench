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
  const receiptIdentifier=value=>fixedToken.test(value)||/^KB:[a-f0-9-]{36}:\d+:[a-f0-9]{12}$/.test(value);
  const mask=text=>text.replace(/[^\n]/g,' ');
  function visibleText(text, maskInlineCode = true, listFences = false) {
    // Preserve positions while masking code, including unfinished streaming fences.
    let fence = null, listIndent = 0;
    let value = text.split('\n').map(line => {
      const prose=line.replace(/^(?: {0,3}> ?)+/,'');
      const list=listFences&&!fence&&/^ {0,3}(?:[-+*]|\d+[.)])[ \t]+(?=`{3,}|~{3,})/.exec(prose);
      let fenceLine=prose;
      if(list)fenceLine=prose.slice(list[0].length);
      else if(listIndent&&!prose.slice(0,listIndent).trim())fenceLine=prose.slice(listIndent);
      const marker = /^ {0,3}(`{3,}|~{3,})/.exec(fenceLine);
      if (fence) {
        if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && /^ {0,3}(`+|~+)\s*$/.test(fenceLine)) {fence=null;listIndent=0;}
        return ' '.repeat(line.length);
      }
      if (marker) { fence = marker[1]; listIndent=list?list[0].length:0; return ' '.repeat(line.length); }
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
      const initial=refs.length;
      const tokens=includeMalformed?/(?<![A-Za-z0-9_:])(?:KB|LAW|CASE):[A-Za-z0-9_:-]+/g:/(?<![A-Za-z0-9_:])(?:KB:[0-9a-f-]{36}:\d+:[0-9a-f]{12}:[0-9a-f]{16}|(?:LAW|CASE):[0-9a-f]{64})(?![A-Za-z0-9_:])/g;
      for (const match of input.matchAll(tokens)){
        if(!includeCases&&match[0].startsWith('CASE:'))continue;
        const reference=match[0],at=offset+match.index,end=at+reference.length;
        const inline=text[at-1]==='`'&&text[end]==='`';
        const quotes=linkedLine&&input.trim()===reference
          ?fixedQuotes(linkedLine.before+reference+linkedLine.after,linkedLine.before.length,reference)
          :fixedQuotes(input,match.index,reference);
        refs.push({reference,at,inLink,...(inLink&&{linkTarget:linkedLine.target}),quotes,...(quotes.length===1&&{quote:quotes[0]}),
          ...(inline&&{markupStart:at-1,markupEnd:end+1})});
      }
      // A renamed shortcut/collapsed Markdown label still needs its original definition key.
      if(linkedLine?.definition&&refs.length>initial)refs.at(-1).definition=linkedLine.definition;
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
      let end = endLabel, target, isLink = false, implicitKey=false;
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
          implicitKey=endReference===endLabel+2;
          target = definitions.get((value.slice(endLabel + 2, endReference) || label).trim().toLowerCase());
          isLink = true;
        }
      } else if (definitions.has(label.trim().toLowerCase())) {
        target = definitions.get(label.trim().toLowerCase()); isLink = true; implicitKey=true;
      }
      if (!isLink) continue;
      const destination=!image && target ? target.replace(/\\([!-\/:-@[-`{-~])/g,'$1').replace(/&amp;/gi,'&') : '';
      add(destination,i,end+1,label);
      if (!image){
        const lineBreak=value.indexOf('\n',end+1);
        const rawLabel=text.slice(i+1,endLabel);
        const codeLabel=/^(?:\*\*|__)?`([^`\n]+)`(?:\*\*|__)?$/.exec(rawLabel);
        const visibleLabel=codeLabel&&fixedToken.test(codeLabel[1])?rawLabel.replace(/`/g,' '):label;
        addKb(visibleLabel,i+1,true,{target:destination,definition:implicitKey&&target&&{start:endLabel+1,end:end+1,key:rawLabel},
          before:value.slice(value.lastIndexOf('\n',i-1)+1,i),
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
        const locator = /`((?:word\/document\.xml:[^`\n]+|page:\d+(?::[^`\n]+)?):chars:\d+-\d+)`[\s。，、；！？,.!?;）)】]*$/.exec(cell);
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
  function chineseNumber(digits) {
    if (!/^[1-9]\d{0,3}$/.test(digits)) return digits;
    const han = '零一二三四五六七八九', units = ['','十','百','千'];
    return [...digits].map((d,i)=>d==='0' ? '零' : han[Number(d)]+units[digits.length-i-1])
      .join('').replace(/零+/g,'零').replace(/零$/,'').replace(/^一十/,'十');
  }
  // A tool name in prose or a code example is not a law citation. Only project checklist rows.
  function lawToolMentions(text){
    if(typeof text!=='string'||!/(?:qx_knowledge\.|mcp__qx_knowledge__)(?:search|read)_law/.test(text))return [];
    const number='[零〇一二三四五六七八九十百千万两0-9０-９]+';
    const article='第'+number+'条(?:之'+number+')?|§[ \t]*[0-9０-９]+';
    const request=new RegExp('^(?:《([^《》]+)》|([\\p{Script=Han}]{1,100}?))[ \\t]*('+article+')(.*)$','u');
    const otherArticle=new RegExp(article);
    const result=[];
    let offset=0,example=false;
    for(const line of visibleText(text,false,true).replace(/(`{2,})([\s\S]*?)\1(?!`)/g,mask).split('\n')){
      const start=offset;
      offset+=line.length+1;
      const row=/^((?: {0,3}> ?)* {0,3}(?:(?:[-+*]|\d+[.)、])[ \t]+)?)(\*\*|__)?(`?)(?:qx_knowledge\.|mcp__qx_knowledge__)(search_law|read_law)\3/.exec(line);
      if(!row){
        if(line.trim())example=/(?:示例|举例|例如|样例|示范|\bexamples?\b|\bsamples?\b)[^。！？]*[：:\s*_]*$/i.test(line);
        continue;
      }
      if(example)continue;
      let at=row[1].length,toolEnd=row[0].length;
      // Paired emphasis around the name belongs to the replacement. Leave whole-row emphasis in place.
      if(row[2]){
        if(line.startsWith(row[2],toolEnd))toolEnd+=row[2].length;
        else at+=row[2].length;
      }
      const detail=/^[ \t]*(?:（([^（）\r\n]+)）|\(([^()\r\n]+)\))/.exec(line.slice(toolEnd));
      if(!detail||text.slice(start+toolEnd,start+toolEnd+detail[0].length)!==detail[0]||detail[0].includes('`'))continue;
      const query=(detail[1]??detail[2]).trim().replace(/^“(.+)”$|^「(.+)」$|^"(.+)"$/u,(_all,a,b,c)=>a??b??c);
      const fields=request.exec(query);
      if(fields&&otherArticle.test(fields[4]))continue;
      const search=!fields&&row[4]==='search_law'&&/^(?:《([^《》]+)》|([\p{Script=Han}]{1,100}(?:法典|法|条例|办法|规定|规则|解释)))(?:[ \t]+(.+))?$/u.exec(query);
      if(!fields&&!search)continue;
      const title=((fields||search)[1]??(fields||search)[2]).trim();
      const articleLabel=fields?fields[3].normalize('NFKC').replace(/^§\s*(\d+)$/,'第$1条'):'';
      const extra=(fields?fields[4]:search[3]||'').trim(),end=toolEnd+detail[0].length;
      const status=/^[ \t]*(?:[—–-]+|[：:])[ \t]*(?:\*\*|__)?(?:同上|工具执行|执行|读取|检索)?(成功|失败)/.exec(line.slice(end));
      const outcome=status?(status[1]==='成功'?'success':'failed'):'';
      result.push({at:start+at,toolEnd:start+toolEnd,end:start+end,action:row[4],title,article:articleLabel,
        label:'《'+title+'》'+articleLabel.replace(/\d+/g,chineseNumber),extra,outcome});
    }
    return result;
  }
  // Also embedded in Harness's native copy function. Do not depend on renderer
  // state or assume that arbitrary text after a heading is a generated record.
  function lawAnswer(text){
    const header='\n\n**本轮独立核验的读取记录**\n\n以下为本轮已读原文节选。对正文断言的支持范围及法律适用仍待核对。\n\n';
    const at=text.lastIndexOf(header),records=[],visible=[];
    if(at>0&&!text.slice(0,at).match(/(?:^|\n) *(?:\x60{3,}|~{3,})/u)){
      let title='';
      for(const line of text.slice(at+header.length).split('\n\n')){
        if(/^《[^《》\n]{1,130}》(（旧条文）)?(，读取使用的行为日 \d{4}-\d{2}-\d{2})?( ※)?(（原文另有限制或例外，摘录未列全）)?$/u.test(line)){
          title=line;
          if(/旧条文|行为日|例外/u.test(line))visible.push(line);
          continue;
        }
        const m=title&&/^「([^\n]+)」 (LAW:[a-f0-9]{64})$/u.exec(line);
        if(m)records.push({title,quote:m[1],reference:m[2]});
        else {visible.push(line);if(!line.startsWith('**主体核对**'))title='';}
      }
    }
    const body=records.length?[text.slice(0,at),...visible].join('\n\n'):text;
    const plain=body.replace(/\[([^\]\n]*)\]\((?:https?:\/\/[^/\s)]+)?\/api\/qx-knowledge\/(?:citation|answer-evidence)\?[^)\s]*?reference=LAW(?::|%3a)[a-f0-9]{64}[^)\s]*\)/gi,'$1')
      .replace(/\x60?LAW(?::|%3a)[a-f0-9]{64}\x60?/gi,'法规引用');
    return {body:plain,markdown:body,records};
  }
  const layout=Object.freeze({safeUrl,citationText,explicitReferences,visibleText,receiptIdentifier,chineseNumber,lawToolMentions,lawAnswer});
  if(typeof module==='object'&&module.exports)module.exports=layout;
  else window.qxCitationLayout=layout;
})();
