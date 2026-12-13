"""Regression cases drawn from the structural forms in the law archive."""
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'legacy/src'))
from cn_contract.library.law_sections import law_fields, law_instruments, split_law


class LawStructureTest(unittest.TestCase):
    def parts(self, text, version='v3'):
        record = SimpleNamespace(record_id='a'*64, version_id='b'*64, fields={'splitter_version': version})
        result = split_law(record, text)
        self.assertEqual(text, ''.join(text[f.start:f.end] for f in result))
        return [(f.article, f.role) for f in result if f.article]

    def test_wrappers_and_inline_without_touching_source_coordinates(self):
        text = ('| | 第一条　正文。\r\r\n**　　**第 二 条\n正文。\n'
                '[第]{.smallcaps}三条　正文。　第四条\r\n正文。\n'
                '[]{#_Toc30 .anchor}第五条之一　正文。\n'
                '第六条　办理事项依照第一条规定。第七条第二款规定的除外。')
        self.assertEqual([a for a, _ in self.parts(text)],
                         ['第一条','第二条','第三条','第四条','第五条之一','第六条'])
        self.assertEqual(law_fields(Path('合成.md'),text)[0]['splitter_version'], 'v3')

    def test_contents_keeps_real_entries_and_ends_at_the_body(self):
        text=('目录\n第一章 总 则\n第一条 目的和范围\n第二条\n第二章 管理\n'
              '第一章 总则\n第一条\n正文。\n第二条\n适用。\n'
              '引用：\n> 第一条 引用原文。')
        self.assertEqual(self.parts(text), [('第一条','contents_candidate'),('第二条','contents_candidate'),
                          ('第一条','article_candidate'),('第二条','article_candidate'),('第一条','quoted_candidate')])
        self.assertEqual(self.parts('目　录\n第一章 总则\n第二章 检查\n第一条\n本条例适用于示例事项。'),
                         [('第一条','article_candidate')])

    def test_prior_parser_versions_replay(self):
        text='合成材料\n第一条 正文。\n**第二条** 文本\n| 第三条 文本'
        self.assertEqual([x[0] for x in self.parts(text, None)], ['第一条'])
        self.assertEqual([x[0] for x in self.parts(text, 'v2')], ['第一条','第二条'])

    def test_mixed_blockquotes_follow_the_instruments_numbering(self):
        text = ('合成条例\n> 第一条 范围。\n第二条 定义。\n> 第三条 事项。\n'
                '> 第四条 主管机关。\n第五条 程序。\n> 第六条 本条例自公布之日起施行。')
        self.assertEqual([role for _, role in self.parts(text)], ['article_candidate'] * 6)
        text = ('第一条 正文。\n援引《示例法》的相关条文如下：\n\n> ----\n\n> 第二条 所引原文。\n'
                '> 第三条 所引原文。\n> 所引附注。\n> 所引说明。\n第四条 正文。')
        self.assertEqual([role for _, role in self.parts(text)],
                         ['article_candidate','quoted_candidate','quoted_candidate','article_candidate'])
        self.assertEqual(self.parts('来函\n引用：\n\n> 第一条 所引原文。'),
                         [('第一条','quoted_candidate')])

    def test_wrapped_references_and_quoted_statute_in_a_non_table_appendix(self):
        text=('第六条 有关单位应落实以下事项。\n第四条第（八）、第（九）项规定的事项按规定办理。\n'
              '第二十九条\n第二十八条所称实物，是指有关建筑物。\n'
              '附件\n一、《合成甲条例》暂时停止适用的条款\n第四条第三款\n引述原句。\n'
              '第八条 引述原句。\n二、《合成乙条例》暂时停止适用的条款\n第八条 引述原句。')
        self.assertEqual(self.parts(text), [('第六条','article_candidate'),('第二十九条','article_candidate'),
                         ('第四条','quoted_candidate'),('第八条','quoted_candidate'),('第八条','quoted_candidate')])

    def test_amendment_article_includes_the_provisions_it_introduces(self):
        text=('第五十二条 某法增加五条，分别作为第一百二十三条至第一百二十七条。内容如下：\n'
              '第一百二十三条 引文。\n第一百二十四条 引文。\n第一百二十七条 引文。\n'
              '第五十三条 本修正案施行。')
        self.assertEqual(self.parts(text), [('第五十二条','article_candidate'),('第五十三条','article_candidate')])
        text=('一、增加三条，作为第三条、第四条、第五条。\n'
              '第三条：“引文。”\n第四条：“引文。”\n第五条：“引文。”\n'
              '二、将某项修改为：“新的文字。”\n重新公布的合成条例\n第一条 目的和范围。\n'
              '第四条 该条例正文。')
        self.assertEqual(self.parts(text), [('第一条','article_candidate'),('第四条','article_candidate')])
        text=('二十一、增加一章，作为第六章“其他规定”，增加8条，分别作为第五十条至第五十七条。内容如下：\n'
              '"第六章 其他规定\n第五十条 组织工作。\n第五十七条 对有关事项进行审查。"\n'
              '二十二、在原有条文后增加三条作为修改后的第三十条、第三十一条、第三十二条。\n'
              '第三十条"新规则。"\n第三十一条"新规则。"\n第三十二条"新规则。"\n'
              '六、对《合成条例》作出修改\n第十四条 修改为：“调整后的规定。”')
        self.assertEqual(self.parts(text), [])

    def test_line_wrap_does_not_steal_a_paragraph_and_foreign_table_is_labelled(self):
        text=('第十九条 安排相关事项。\n第十八条第一款规定的事项另行处理。\n'
              '第二十条\n第二十条 自公布之日起施行。\n'
              '| 刑法条文 | 罪名 |\n+----+----+\n| 第六条第一款 | 示例 |\n')
        self.assertEqual(self.parts(text), [('第十九条','article_candidate'),('第二十条','article_candidate'),
                                           ('第六条','quoted_candidate')])

    def test_boundaries_between_embedded_instruments_and_apparent_references(self):
        text=('合成甲条例\n（2025年1月1日会议通过）\n第一条 甲的正文。\n第二条 甲的结语。\n'
              '合成乙条例\n（2025年1月2日会议通过）\n第一条 乙的正文。\n'
              '合成乙条例\n（草 案）\n第一条 乙的草案正文。\n')
        scopes=law_instruments(text)
        self.assertEqual([(s['title'],s['role']) for s in scopes],
                         [('合成甲条例','instrument'),('合成乙条例','instrument'),('合成乙条例（草案）','draft')])
        fragments=split_law(SimpleNamespace(record_id='a'*64, version_id='b'*64, fields={'splitter_version':'v3'}),text)
        self.assertTrue(all(any(s['start']<=f.start<f.end<=s['end'] for s in scopes) for f in fragments))
        self.assertFalse(any(f.ambiguous for f in fragments))
        self.assertFalse(law_instruments('合成甲条例\n第一条 关于《合成乙条例》正文另行核对。'))

    def test_terminal_schedules_leave_the_last_article_at_its_own_source_range(self):
        for heading, body in [
            ('附表一：', '费用税额表\n+-----+-----+\n| 税目 | 税额 |'),
            ('附件一　辅助指挥、联络的符号和信号', '+-----+\n| 内容 |'),
            ('个人所得税税率表一（综合所得适用）', '-------  --------\n级数  税率'),
            ('附图', '![](media/map.png)'), ('用地界线示意图', '![](media/map.png)'),
            ('【附录】', '工程项目目录\n1 熔剂用石灰岩'), ('![](media/map.png)', ''),
            ('附件：1. 决定书范本', '2. 通知书范本\n附件1\n决定书范本'),
            ('附件', ''),
        ]:
            with self.subTest(heading=heading):
                prefix='合成条例\n第一条 正文。\n第二条 本条例自公布之日起施行。\n'
                text=prefix+heading+'\n'+body
                scopes=law_instruments(text)
                self.assertIn(len(prefix), [s['start'] for s in scopes if s['role']=='support'])
                record=SimpleNamespace(record_id='a'*64,version_id='b'*64,fields={'splitter_version':'v3'})
                parts=split_law(record,text)
                self.assertEqual(max(f.end for f in parts if f.article=='第二条'),len(prefix))
                self.assertEqual(text,''.join(text[f.start:f.end] for f in parts))
        text=('第二条 本法自公布之日起施行。\n附表一：\n应税项目表\n| A | B |\n'
              '附表二：\n污染物税额表\n| C | D |')
        scopes=law_instruments(text)
        self.assertEqual([(s['title'],s['start']) for s in scopes if s['role']=='support'],
                         [('应税项目表',text.index('附表一')),('污染物税额表',text.index('附表二'))])

    def test_tables_used_by_an_article_and_prior_announcements_do_not_end_it(self):
        for text in [
            '第一条 标准如下：\n税额表\n+------+------+\n| A | B |',
            '第一条 本条所列示意如下：\n附图：\n![](media/drawing.png)',
            '第一条 本条所列材料如下：\n附件：\n经办人登记表\n| A | B |',
            '第一条 表格：\n+-----+\n| 内容 |\n+-----+',
            '第一条 说明书包含以下内容。\n附图中除必需的词语外，不应当含有其他注释。',
            '附件一：资料清单\n第一条 正文。\n第二条 本条例自公布之日起施行。',
        ]:
            with self.subTest(text=text):
                self.assertFalse(any(s['role']=='support' and s['start']>0 for s in law_instruments(text)))

    def test_provenance_notes_after_the_closing_clause_stay_outside_it(self):
        for appendix in ('[^1]: PDF题注有误。', '+-----+\n| 主送：各有关机关。 |',
                         '关于《合成条例\n（草案）》的说明\n说明文字。', '![](media/foot.png)'):
            inline = appendix.startswith('![')
            text='合成条例\n第二条 本条例自公布之日起施行。'+('' if inline else '\n')+appendix
            self.assertEqual(law_instruments(text)[-1]['start'],text.index(appendix))
        issued='某机关公告\n现予公布。\n第一条 正文。\n第二条 本规定自公布之日起施行。\n附表：\n项目目录'
        self.assertEqual((law_instruments(issued)[0]['role'],law_instruments(issued)[0]['title']),
                         ('instrument',''))

    def test_attached_trial_opinion_keeps_its_own_articles_and_model_text_keeps_its_role(self):
        for name,role in [('若干意见','instrument'),('登记示范文本','support')]:
            text=('某机关印发合成文件的通知\n现予公布。\n附：\n最高人民法院\n'
                  '关于规范某事务的\n'+name+'（试行）\n第一条 本文件适用。\n第二条 本文件施行。')
            attachment=law_instruments(text)[-1]
            self.assertEqual(attachment['start'], text.index('附：'))
            self.assertEqual(attachment['role'],role)
            self.assertEqual(attachment['title'],'最高人民法院关于规范某事务的'+name+'(试行)')
if __name__=='__main__': unittest.main()
