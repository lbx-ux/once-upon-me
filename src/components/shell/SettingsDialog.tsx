'use client'

/**
 * SettingsDialog —— 侧栏底部那一格「设置」点开的东西（用户 2026-10-17 要的）
 *
 * 现在里面两节：手机横屏提示（2026-10-19）与阅读器背景（书底下铺哪一张，
 *   2026-10-18 用户要的）。第一版（2026-10-17）是「阅读偏好」（读独读版时翻页
 *   交给谁），2026-10-20 又加了共读版那一档。
 *   ★ 2026-12-08 用户把这两节一起删了——原话「在增加一个自动朗读的功能，
 *     然后就删除外面的独读版和共读版自动朗读这一块」。自动朗读现在只有阅读器里
 *     那两个按钮（底栏那颗管这一页、右上角浮层里那颗管整本），偏好那一层连同
 *     `lib/reading-prefs.ts` 一起没了。多一条偏好就多一节、`<section>` 直接往下排
 *     （`settings-dialog.css` 那个 grid 就是为此写的间距）——这条形状照旧成立。
 *
 * 复用 `Dialog` 那个壳（Esc、点遮罩关、焦点进来、`aria-modal`、`aria-labelledby`）：
 *   另写一个浮层就会多一套"怎么关"的习惯，而两个浮层必须一模一样
 *   （理由写在 `Dialog.tsx` 的文件头——那一份是这道纪律唯一的出处；
 *   原来还并列着一份在 `HelpDialog.tsx`，那个弹窗 2026-10-18 拆掉了）。
 *
 * 没有"保存"按钮，改一下即时生效、即时落盘。一节只有两颗单选的选择，
 *   读完还要记得按一下保存，多出来的那一步只会制造"我到底存上了没有"的疑问。
 *   底栏那颗「知道了」是关窗，不是提交——所以它写成"知道了"而不是"保存"。
 *   底图那一节也一样：选完要回到阅读器那一屏才看得见（那是另一条路由），
 *     所以它的小字里写了这一句。它不是一个"没生效"的疑问，是一句下一步。
 *
 * 弹窗里只有每节那一行小字。2026-10-17 用户看着截图圈掉了阅读偏好下面那两句注解
 *   （原话：「下面画圈的这句话不要了」）；2026-12-08 那一节本身也删了，但那两条判断
 *   对剩下的节仍然成立：
 *
 *   · 「只有整本书每一页都录了朗读时才生效」——这一条由阅读器自己说：碰到半本
 *     有录音的书，那一屏的正文下面就写着"这本书只有 N/M 页有朗读，所以没有给
 *     朗读控件"。它出现在真会撞上它的那一刻，而不是出现在一个大部分人
 *     用不到它的设置页里（与侧栏那几格"常驻的说明会被读成背景噪音"同一条判断；
 *     2026-10-18：「帮助」那一格自己也按这条判断走了——整格拆掉）。
 *   · 「这个选择只存在这台设备的这个浏览器里」——界面上没有任何地方再说这件事了。
 *     它没有变成假的（`lib/reader-paper.ts` 与 `lib/rotate-hint.ts` 仍然
 *     只写 `localStorage`，换设备还是要重选），但看不见了：这一条留在 docs/known-tradeoffs.md
 *     与那两个文件的文件头里，是给接手的人看的，不是给用户看的。
 *     ★ 底图那一节不把这句话加回来：那不是"补上漏掉的说明"，
 *       是把用户亲手圈掉的东西换个地方再写一遍。
 *
 * 单选两颗不自己画：原生 radio 在三个浏览器里都认得出来、带回焦点环、
 *   带高对比度，自己画一颗要连带管这一整套。与「帮助」里那个复选框同一条纪律。
 *   底图那七行同样用原生 radio——画的是旁边那格缩略图，不是那颗钮。
 */

import Dialog from '@/components/dialog/Dialog.tsx'
import { READER_PAPERS } from '@/lib/reader-paper.ts'
import { useReaderPaper, useRotateHint } from '@/lib/use-reading-prefs.ts'

export default function SettingsDialog({ onClose }: { onClose: () => void }) {
  const { paper, setPaper } = useReaderPaper()
  const { rotateHint, setRotateHint } = useRotateHint()

  return (
    <Dialog
      title="设置"
      onClose={onClose}
      width={520}
      footer={
        <button type="button" className="dlg__go" onClick={onClose}>
          知道了
        </button>
      }
    >
      {/* ── 第一节：手机横屏提示（2026-10-19 移动端适配） ─────────────────────
          ★ 这一节存在的**唯一理由**是让那层提示可关**也可再打开**：
            阅读器里那颗「仍然竖着看」是单向的（它只写 `off`），
            而一个只能关不能开的开关是个陷阱。所以改回来的入口在这里，
            阅读器里那行小字（"想改回来，到「设置 · 手机横屏提示」…"）指的正是这一处。

          ★ 桌面上这一节**照样显示**，不做"手机上才出现"的分支：偏好是这台设备的，
            而人在桌面浏览器里也可能把窗口拉窄、或者用触屏笔记本。少一个分支，
            就少一处"为什么我这儿没有这一项"。 */}
      <section className="prefs">
        <h3 className="prefs__title">手机横屏提示</h3>
        <p className="prefs__lead">在手机上竖着翻开一本书时，要不要提示你把手机横过来。</p>

        <fieldset className="prefs__opts">
          <legend className="sr-only">手机横屏提示</legend>

          <label className="prefs__opt">
            <input
              type="radio"
              name="reader-rotate-hint"
              value="ask"
              checked={rotateHint === 'ask'}
              onChange={() => setRotateHint('ask')}
            />
            <span className="prefs__opt-body">
              <span className="prefs__opt-name">提示我横过来</span>
              <span className="prefs__opt-note">
                竖屏翻开书时压一层提示；横过来之后书按屏幕高铺满，一页大得多。
              </span>
            </span>
          </label>

          <label className="prefs__opt">
            <input
              type="radio"
              name="reader-rotate-hint"
              value="off"
              checked={rotateHint === 'off'}
              onChange={() => setRotateHint('off')}
            />
            <span className="prefs__opt-body">
              <span className="prefs__opt-name">不提示</span>
              <span className="prefs__opt-note">直接看竖屏那一版。</span>
            </span>
          </label>
        </fieldset>
      </section>

      {/* ── 第二节：阅读器背景（2026-10-18） ────────────────────────────────
          用户的顺序是"多给几张、我在设置里挑"，所以这里**不替他挑**：
          七行平铺，第一行就是默认那一档（`READER_PAPERS` 的次序）。
          ★ 每行只有名字、没有说明文字：七行各写一句注解会变成一堵墙，
            而这一列的名字（暖纸/木桌/亚麻…）本来就是自解释的——
            真要一句话，那是缩略图那一格的活。 */}
      <section className="prefs">
        <h3 className="prefs__title">阅读器背景</h3>
        <p className="prefs__lead">
          读一本书时，书底下那一层铺什么。两台阅读器都跟着换，改完回到阅读器就是新的底。
        </p>

        <fieldset className="prefs__opts">
          <legend className="sr-only">阅读器背景</legend>

          {READER_PAPERS.map((option) => (
            <label className="prefs__opt prefs__opt--paper" key={option.key}>
              <input
                type="radio"
                name="reader-paper"
                value={option.key}
                checked={paper.key === option.key}
                onChange={() => setPaper(option.key)}
              />
              {/* 缩略图是**装饰**：这一行说的是名字，读屏念名字就够了。
                  `plain` 那一档没有图，露出来的就是 `.prefs__swatch` 的底色（`--bg`）
                  —— 那正是它在阅读器里的样子 */}
              <span
                className="prefs__swatch"
                aria-hidden="true"
                style={option.thumb ? { backgroundImage: `url(${option.thumb})` } : undefined}
              />
              <span className="prefs__opt-body">
                <span className="prefs__opt-name">{option.label}</span>
              </span>
            </label>
          ))}
        </fieldset>
      </section>
    </Dialog>
  )
}
