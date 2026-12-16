import type { Language, Publication } from "./publication";

/** 仅供访客浏览的双语样刊，语言切换时保留站点和文章地址。 */
export function exampleBlogs(lang: Language): Publication[] {
  const t = (zh: string, en: string) => lang === "zh" ? zh : en;

  return [
    {
      handle: "lin",
      title: t("林澈", "Lin Che"),
      subtitle: t("住在山脚，写散步时捡到的小事。", "I live at the foot of a mountain and write about things I find on walks."),
      cover: "forest",
      sample: true,
      posts: [
        {
          slug: "old-trail",
          title: t("松针底下，还有一条路", "A trail under the pine needles"),
          summary: t("雨把山坡冲洗了一遍，也把一排旧石阶还给了我们。", "A night of rain washed the hillside clean and gave us back a flight of steps."),
          tags: [t("山野", "Outdoors"), t("散步", "Walks")],
          date: "2026-12-12",
          minutes: 1,
          image: "/images/islands/trail.webp",
          body: t(
            "昨夜下了场大雨。早上走到水塔背后，鞋尖磕着一块方石头。我用手杖把松针往两边拨，数到第十七级，已经站在老茶厂的后门了。\n\n守门的大爷看见我，问山下那口井还在不在。他年轻时每天挑两桶水从这里上来。我说在的，井沿边还搁着一只蓝瓷碗。他笑了，说那碗是他家吃面用的。",
            "It poured last night. Behind the water tower this morning, my boot caught on a square stone. I brushed the pine needles aside with my walking stick. Seventeen steps later I was at the back gate of the old tea factory.\n\nThe watchman asked if the well was still there at the foot of the hill. As a boy he’d carried two buckets up these steps every day. I told him it was, and that a blue bowl still sat on the rim. He grinned. His family used to eat noodles out of that bowl.",
          ),
        },
        {
          slug: "tent-light",
          title: t("关掉营灯的十分钟", "Ten minutes with the lantern off"),
          summary: t("在山里等一场流星雨，先等来了隔壁帐篷的晚饭。", "We went up the mountain for a meteor shower. Dinner arrived first."),
          tags: [t("山野", "Outdoors"), t("露营", "Camping")],
          date: "2026-11-18",
          minutes: 1,
          image: "/images/islands/stars.webp",
          body: t(
            "说好了十点一起关灯看流星。黑下来以后，先是听见溪水，接着是一声很轻的咔哒。隔壁锅盖掀开了，一阵萝卜排骨汤的香气顺着风飘进来。\n\n有人在黑暗里递给我一杯汤，杯柄准确地碰到了我的食指。等我喝完，眼睛也适应了夜色。对面山脊上多了一排冷杉，每一棵的尖顶都看得清清楚楚。",
            "We’d agreed to switch off our lanterns at ten to watch for meteors. In the dark I heard the creek, then a soft clink. Someone had lifted the lid off a pot next door. The wind brought the smell of pork ribs and daikon.\n\nA mug of soup came out of the dark, its handle landing neatly against my index finger. By the last sip my eyes had adjusted. A row of firs had appeared on the opposite ridge. I could pick out every pointed tip.",
          ),
        },
        {
          slug: "left-page",
          title: t("左页留给天气", "The weather gets the left page"),
          summary: t("一本记了半年的散步手帐，翻起来有点像翻动画书。", "Six months of walks in a notebook that doubles as a flipbook."),
          tags: [t("散步", "Walks"), t("手记", "Notes")],
          date: "2026-10-27",
          minutes: 1,
          image: "/images/islands/notebook.webp",
          body: t(
            "从四月起，每次散步回来，我都在手帐左页画厨房窗外那棵柿子树。咖啡滴完就停笔，通常只够画一截枝条，外加当天的云。右页才写路上遇见的人和事。\n\n今天小侄女来玩，捏着书角飞快地翻了几遍。她指给我看，九月有颗柿子，花了整整六页才把一根细枝压弯。",
            "Since April I’ve ended each walk by drawing the persimmon tree outside my kitchen window on the left page of my notebook. I stop when the coffee’s done dripping. There’s usually time for one branch and the day’s clouds. The right page is for people I met along the way.\n\nMy niece came over today and flipped through the pages with her thumb. She showed me how, in September, one persimmon took six whole pages to bend a twig.",
          ),
        },
      ],
    },
    {
      handle: "mori",
      title: t("森真纪", "Maki Mori"),
      subtitle: t("在港口边做书，收集街上的字和颜色。", "I make books by the harbour and collect lettering and colours from the street."),
      cover: "port",
      sample: true,
      posts: [
        {
          slug: "blue-letters",
          title: t("面包店招牌上的海蓝色", "The blue on the bakery sign"),
          summary: t("为了一本小书的封面，我带着色卡在巷口站了三个早晨。", "For a small book cover, I spent three mornings on a street corner with a fan of colour swatches."),
          tags: [t("街巷", "Streets"), t("设计", "Design")],
          date: "2026-12-09",
          minutes: 1,
          image: "/images/islands/town.webp",
          body: t(
            "港口第二条巷子里，面包店的蓝招牌九点钟最好看。早一刻偏灰，晚一刻，太阳越过屋顶，金色的字就亮得让人眯眼。我去比了三次颜色，三次都选了不同的蓝。\n\n第四天，老板娘从柜台底下翻出半罐旧漆。罐子上写着船名。她父亲每年春天给渔船刷完漆，剩下的刚好够刷这块招牌。",
            "The bakery sign two streets up from the harbour looks best at nine. A quarter hour earlier it’s a little grey. A quarter hour later the sun clears the roof and the gold letters make you squint. Three times I went to match the colour. Three times I picked a different blue.\n\nOn the fourth morning the baker found half a tin of paint under the counter. It had a boat’s name on it. Every spring her father painted his fishing boat and had just enough left over for the sign.",
          ),
        },
        {
          slug: "crooked-r",
          title: t("一枚站不直的字母", "A lowercase r with a lean"),
          summary: t("给旧打字机换了色带，才认出外婆的明信片。", "A fresh typewriter ribbon gave away the secret of my grandmother’s postcards."),
          tags: [t("字体", "Type"), t("手记", "Notes")],
          date: "2026-11-21",
          minutes: 1,
          image: "/images/islands/typewriter.webp",
          body: t(
            "修理铺说，这台打字机还有一个毛病，小写的 r 总往右倒。我拿回家，试着打了一行海港的法文地址。纸刚卷出一半，我就跑去翻装明信片的铁盒。\n\n外婆寄来的每张卡片上，街名里的两个 r 都靠在一起，像一对躲雨的人。下午我给修理铺打了个电话，请他们把订好的零件退了。",
            "The repair shop said the typewriter still had one fault. Its lowercase r leaned to the right. Back home I typed out the harbour address in French. Halfway through rolling the paper out, I went looking for the tin of postcards.\n\nOn every card my grandmother had sent me, the two r’s in the street name huddled together like a couple sheltering from the rain. That afternoon I rang the shop and asked them to send the spare part back.",
          ),
        },
        {
          slug: "last-ferry",
          title: t("末班船开走之前", "Before the last ferry leaves"),
          summary: t("每天下午六点十分，工作室的窗子会变成一张校样。", "At ten past six each evening, the studio window turns into a printer’s proof."),
          tags: [t("设计", "Design"), t("手记", "Notes")],
          date: "2026-10-16",
          minutes: 1,
          image: "/images/islands/window.webp",
          body: t(
            "排这本诗集的时候，我把目录印在薄纸上，贴到了工作室的窗玻璃上。傍晚六点十分，末班船经过，船顶那道白线正好从第一行诗题下面慢慢划过去。\n\n隔天我把行距放宽了两毫米。这回船开到窗框另一头，桅杆也没撞到上一行的字。印厂问我版式定了没有，我说，刚刚试航通过。",
            "While setting a book of poems, I printed the contents page on thin paper and taped it to the studio window. At ten past six the last ferry went by. The white line of its roof slowly underlined the first title.\n\nThe next day I added two millimetres of space between lines. This time the ferry made it all the way across the window without its mast hitting the letters above. The printer called to ask if the layout was final. It had just passed its sea trials, I said.",
          ),
        },
      ],
    },
  ];
}
