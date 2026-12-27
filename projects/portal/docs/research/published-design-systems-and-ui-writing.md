# Published design systems, CJK visual foundations, and UI writing frameworks

**Choose what stays visible beside a reference image.** [Linear][refresh] dims the sidebar but keeps navigation in reach. [Apple][dark] gives immersive media as a reason to let controls recede. [WeChat][wechat] asks each page to show where people are and how to get back. Test those differences with the same **Post** and **Files** before comparing colors.

**Start with 14 px text on 22 px lines for desktop controls.** [Ant Design][ant-type] recommends that pair. [TDesign][td-type] gets there by adding 8 px to the type size. That rule gives a **Post** set at 16 px a 24 px line without squeezing Chinese characters to fit more text.

**Use the same words before and after an action.** A **Member** who taps 上传文件 should see which **File** finished or which one needs a retry. [Shopify][content] recommends using the same term for the same action. Apply the same discipline to identity. Show the **Organization** name in the sign-in email and at home. Keep the software name in the public repository.

Primary sources checked 2026-12-27 UTC. The synthesized options below are research inputs for downstream product decisions, not final specifications.

## How do established design systems show hierarchy?

**Apple gives content priority over controls.** [Apple's Human Interface Guidelines][color] warn against using the color of a borderless button for static text. Apple's system colors adapt to appearance, vibrancy and accessibility settings. Use semantic names such as primary text and base background so the theme can change their values. [Dark Mode][dark] dims backgrounds and brightens foregrounds without simply inverting colors. Apple recommends following the system and testing increased contrast and reduced transparency separately and together. Apple gives immersive viewing as a rare exception to supporting both modes. For a **Drive**, distinguish a base canvas from an elevated menu in both modes. The concrete dark background levels below come from Arco.

**Linear changed both the palette and the layout.** The [2020 theme editor][themes] derived borders and raised boxes from a few colors. The [redesign account][linear] describes replacing 98 variables per theme with base color, accent color and contrast. Linear used LCH, a color model that separates lightness, chroma and hue, to distinguish the background, panels and dialogs. It reduced the blue tint and made text and neutral icons darker in light mode and lighter in dark mode. The [2024 release][linear-ui] increased contrast in both themes. The [2026 refresh][refresh] dimmed the sidebar, shortened the tab bar and removed some separators. The main view gained emphasis without losing the navigation rail.

**Radix assigns jobs to steps.** [Radix Colors][radix] gives each scale 12 steps. Its [palette guide][palette] separates gray, accent and status colors. Neutral gray avoids a competing tint beside a photograph.

| Steps | Published use | Example in a **Drive** |
| --- | --- | --- |
| 1 and 2 | App and subtle backgrounds | Put the canvas on 1 and the **Folder** rail on 2. |
| 3 to 5 | Rest, hover and pressed or selected backgrounds | Change the selected row, not the thumbnail. |
| 6 to 8 | Separators, control borders and stronger hover or focus outlines | Use 6 between groups, 7 around an input and 8 for keyboard focus. |
| 9 and 10 | Solid fill and its hover state | Fill the upload button. Check its label against both fills. |
| 11 and 12 | Lower and higher contrast text | Give the date less weight than the **File** name. |

**Do not transfer step numbers between systems.** [GitHub Primer][primer] numbers neutrals 0 through 13. It checks text and borders against `bgColor-muted` and treats step 8 as the minimum for interactive borders there in the default themes. Its `bgColor-default` changes with the mode. A control can ask for a focus outline by name without knowing which gray the theme uses.

**Basecamp removed competing ways to start.** Its [Basecamp 3 preview][basecamp] put navigation directly on the page background instead of a separate strip. It kept the breadcrumb distinct and placed the New button beside the heading at the top left. The old [Milestones blank slate][blank] had nine links, a sidebar and a video. The redesign sketch grouped an illustration, a heading, at most three lines of explanation and one button on a flat gray page. [Basecamp's argument against overkill][overkill] applies to steps as well as tools. [Notion's head of design][notion] describes starting with language and avoiding novelty. A borderless reading column is one way to apply those principles, not a layout rule that Notion publishes.

### Which measurements transfer to Simplified Chinese?

| Source | Type and spacing | Color and hierarchy |
| --- | --- | --- |
| Ant Design 5 | [Ant's type guide][ant-type] prefers system fonts, pairs 14 with 22 and usually needs only weights 400 and 500. | [Ant's palette][ant-color] has 12 primary colors and 120 colors in total. Its [dark mode guide][ant-dark] keeps the same information hierarchy and cautions against excessive contrast. |
| ByteDance Arco Design | [Arco][arco] sets 14 px as the main size and 12 px as the minimum. It recommends 3 to 5 sizes with gaps of 2 to 4 px. Its default line height is 1.4 times the size. It discusses 1.5 to 2 times or more for Chinese readers. | [Arco's dark theme][arco-dark] uses `#17171A` for the page, `#232324`, `#2a2a2b` and `#313132` for successive containers and `#373739` for menus and tooltips. All five use white in light mode. |
| Tencent TDesign | [TDesign][td-type] starts the mobile scale at 10 px and desktop at 12 px. Desktop body text uses 14 px. The first sizes rise by 2 px. Line height equals `font-size + 8px`. | [TDesign][td-color] distinguishes 14 neutrals from 10 steps per functional color. Its [dark mode guide][td-dark] reduces saturation and asks for at least 4.5:1 contrast for body text. |
| WeChat and WeUI | [WeChat][wechat] uses system fonts at 22, 17, 15, 14 and 12 pt. It estimates a physical touch target of 7 to 9 mm. Do not copy desktop pixel dimensions onto a phone. | [WeUI][weui] supplies familiar cells, buttons, dialogs and progress indicators. WeChat allows 2 to 5 tabs in a single bar per page. It recommends no more than 4 to leave room for taps and a back control on secondary pages. |

**Check opacity against the actual background.** [TDesign's font page][td-type] lists black at 90%, 60%, 40% and 26% in light mode and white at 100%, 55%, 35% and 22% in dark mode. Its [dark token table][td-dark] instead uses white at 90%, 60%, 40% and 26% for headings, secondary text, placeholders and disabled text. [Arco][arco-dark] uses 90%, 70%, 50% and 30%. Test a **File** name on both the canvas and the selected row. A disabled label's opacity says nothing about legibility on either background.

## What should we adopt directly, and what changes the layout?

**Keep the same rules across all three trials.** The guides agree more closely on legibility, consistent roles and hierarchy than on a particular scale. Use these Day 0 defaults to compare layouts:

- **Color by role.** Name the canvas, raised panel, divider, focus ring and text roles. Map them to light and dark values. In dark mode give a menu a lighter background than its base canvas, as in [Arco][arco-dark]. Reserve one restrained accent for actions and interactive states. Give warnings their own label and color.
- **Light first, both modes on day one.** Use light for the initial design and as the fallback when the system gives no preference. Follow the system otherwise. Check the same selection, focus, upload and error states in both modes. Skip a theme editor.
- **System type with Chinese fallbacks.** Start with the platform UI font and include Hiragino Sans GB, Microsoft YaHei UI, Microsoft YaHei and Source Han Sans CN before generic sans-serif, following [TDesign][td-type]. Try 12 px on 20 px lines for dates, 14 on 22 for controls, 16 on 24 for **Posts** and 20 on 28 for headings. Keep normal Hanzi spacing. Never apply negative tracking to fit a name. [Apple][type] recommends testing legibility at actual viewing distances.

### What does a **Member** see beside the same image?

These are proposed layouts. The links identify the principle each trial borrows. None of the sources prescribes the pane arrangement or predicts how quickly **Members** will learn it.

| Approach and borrowed principle | Proposed layout, boundaries and density | Remove on Day 0 | Expected tradeoff for **Members** |
| --- | --- | --- | --- |
| **1. Stepped neutral layering.** Dim navigation as [Linear][refresh] does. Assign [Radix steps][radix] to [Primer-style roles][primer]. | Keep a narrow rail beside a compact list and a preview pane. Combine tabs and actions in one header. Use tonal steps between panes, a raised menu and few dividers in either mode. | Drop stacked toolbars, boxed rows and a permanent details panel. | Frequent reviewers can compare names without leaving the image. A first-time reader can miss a faint selection. The rail also costs preview width. |
| **2. Content-first deference and calm grouping.** Give media priority as [Apple][dark] suggests for immersive viewing. Borrow [Basecamp's grouping][blank] and [Notion's emphasis on language][notion]. | Give the **Post** one wide, borderless column. Keep the image, caption and source **File** together. Separate replies with generous space. Open the **Drive** separately. | Drop the persistent rail, thumbnail grid and repeated action bars. | Readers see more image detail beside the explanation. Comparing several **Files** takes more trips back to the list. |
| **3. Chinese everyday zero-training clarity.** Borrow [WeUI cells][weui], [WeChat navigation][wechat], [TDesign leading][td-type], [Ant wording][ant-copy] and [Arco type levels][arco]. | Show the **Space** and **Folder** path above divided rows. Pair each thumbnail with a name and a labeled action. Open a separate preview with a visible back control on phones. Keep the path and labels on desktop. | Drop hover-only controls, unlabeled gestures and nested action menus. | Occasional readers can find the next action without guessing an icon. Taller rows show fewer references at once. |

**Test the cost of each layout.** Ask frequent and occasional **Members** to open a **Post** in **Commons**, find the original among similarly named **Files** and return to the reply they were reading. Count wrong opens, backtracks and requests for help on phone and desktop. Repeat in dark mode. Treat zero training as a test condition, not a claim about Chinese readers.

## What do UI writing guides agree on for Simplified Chinese?

[Apple][writing] recommends familiar words and a common vocabulary. [Ant Design][ant-copy] puts the reader's goal first and asks for a next step instead of a bare failure notice. [Atlassian][atlassian] distinguishes a warning before possible loss from an error after something goes wrong. [WeChat][wechat] recommends feedback beside the action. Its success icon disappears after 1.5 seconds, so WeChat rules it out for errors. Apply those rules to Chinese as follows. The examples are proposed UI text.

| Situation | Rule | Example |
| --- | --- | --- |
| Action and result | [Shopify][content] starts with an active verb. Name the object and report only what finished. Keep internal service names and error codes out of the instruction. | Use 上传文件, then 已上传 3 个文件。 If the button only opens a picker, use 选择文件. |
| Recoverable error | [Polaris][errors] puts the fact and remedy beside the affected item. Skip blame and routine apologies. [Shopify][voice] allows an apology when the service caused the problem. | Keep 海报.png 未上传。请检查网络连接后重试。 beside the failed row with 重试. |
| Empty **Drive** | Explain what belongs here. Offer [one primary action][empty] if the **Member** can take it. | 这里存放本空间共享的文件。 Use 上传文件. |
| Destructive confirmation | Combine [advance warning][atlassian] with [consistent delete labels][voice]. Name the exact target and consequence. Say whether recovery is possible only when known. | Ask 从这篇帖子中移除海报.png 的引用？ Explain 文件仍保留在网盘中。 Offer 移除引用 and 取消. For actual deletion, name the **File** and who loses access before offering 删除文件. |

**Set one Chinese house style.** Leave one space between Hanzi and Latin text or digits. Use full-width Chinese punctuation in sentences and no final period on buttons. Preserve literal filenames. For example, 已上传 2 个 PDF 文件。 These spacing rules are local choices, not a shared prescription in the writing guides.

**Decide how warm ordinary guidance should sound.** [Atlassian][tone], [Apple][writing] and [Shopify][voice] keep the voice consistent and vary tone by situation. Compare neutral 可在这里分享参考图。 with conversational 把参考图发到这里吧。 Keep the same upload button. Limit this choice to low-risk guidance. Errors, access decisions and deletion prompts need the same precise wording either way.

## Which name belongs in the product and which belongs in the repository?

**Separate the name of the software from the place people recognize.** [37signals][names] chose familiar words for Basecamp, Backpack and Campfire. Jason Fried describes abandoning a thesaurus search and choosing ONCE to explain paying once. He also [describes group chat][chat] as a familiar task that needs little explanation. [Campfire][campfire] offers rooms, invitations and direct messages in software people can host and customize themselves. The [ONCE server account][once] describes a separate installation per company. In [37signals' example][chat], a company keeps Slack for general conversation and runs Campfire separately for executives. A product name distinguishes the tools there. For a single collaboration home, ask **Members** to recognize only the **Organization**. Neither account specifies how to brand sign-in mail.

| Where the name appears | Pass | Fail |
| --- | --- | --- |
| Live deployment | Configure one **Organization** name. Repeat it in the home header, sign-in screen, email sender display name and subject. Ask a new **Member** to identify who sent the message and where the link leads before opening it. | A software prefix competes with the sender, or the reader mistakes **Commons** for the **Organization**. A familiar display name alone cannot authenticate mail. |
| Public repository and installation guide | Choose an everyday word a reader can say, spell and understand without a dictionary. Ask someone to read the installation instruction aloud and distinguish the software from the **Organization** it hosts. | Reject a coined spelling, a joke that needs explaining or a second meaning for **Member**, **Space**, **Commons**, **Post**, **Block**, **Drive**, **Folder**, **File**, **Org Admin** or **Space Manager**. |

[refresh]: https://linear.app/now/behind-the-latest-design-refresh
[dark]: https://developer.apple.com/tutorials/data/design/human-interface-guidelines/dark-mode.json
[wechat]: https://developers.weixin.qq.com/miniprogram/design/
[ant-type]: https://ant.design/docs/spec/font
[td-type]: https://tdesign.tencent.com/design/fonts
[content]: https://shopify.dev/docs/apps/design/content
[color]: https://developer.apple.com/tutorials/data/design/human-interface-guidelines/color.json
[themes]: https://linear.app/changelog/2020-12-04-themes
[linear]: https://linear.app/now/how-we-redesigned-the-linear-ui
[linear-ui]: https://linear.app/changelog/2024-03-20-new-linear-ui
[radix]: https://www.radix-ui.com/colors/docs/palette-composition/understanding-the-scale
[palette]: https://www.radix-ui.com/colors/docs/palette-composition/composing-a-palette
[primer]: https://primer.style/foundations/color/overview
[basecamp]: https://signalvnoise.com/svn3/previewing-the-basecamp-3-refresh/
[blank]: https://signalvnoise.com/posts/2322-design-decisions-new-basecamp-blank-slates
[overkill]: https://basecamp.com/overkill
[notion]: https://www.notion.com/blog/meet-randy
[ant-color]: https://ant.design/docs/spec/colors
[ant-dark]: https://ant.design/docs/spec/dark
[arco]: https://arco.design/docs/spec/style-guideline
[arco-dark]: https://arco.design/react/docs/dark
[td-color]: https://tdesign.tencent.com/design/color
[td-dark]: https://tdesign.tencent.com/design/dark
[weui]: https://github.com/Tencent/weui-wxss/tree/master/
[type]: https://developer.apple.com/tutorials/data/design/human-interface-guidelines/typography.json
[writing]: https://developer.apple.com/tutorials/data/design/human-interface-guidelines/writing.json
[ant-copy]: https://ant.design/docs/spec/copywriting
[atlassian]: https://atlassian.design/content/writing-guidelines
[errors]: https://github.com/Shopify/polaris/blob/main/polaris.shopify.com/content/content/error-messages.mdx
[voice]: https://shopify.dev/docs/apps/design/content/voice-and-tone
[empty]: https://polaris-site-prod-kit.shopify.prod.shopifyapps.com/components/layout-and-structure/empty-state
[tone]: https://atlassian.design/content/voice-and-tone-principles
[names]: https://37signals.com/podcast/aim-for-a-name/
[chat]: https://37signals.com/podcast/rework-live/
[campfire]: https://once.com/campfire
[once]: https://dev.37signals.com/once-app-server/
