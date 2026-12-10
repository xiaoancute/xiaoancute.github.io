import type { FootprintConfig } from "../types/footprintConfig";

/**
 * 足迹地图配置
 *
 * name 必须和 /public/maps/china.json 里的省份名称一致，例如：
 *   北京市 / 天津市 / 河北省 / 山西省 / 内蒙古自治区 / 辽宁省 / 吉林省 / 黑龙江省
 *   上海市 / 江苏省 / 浙江省 / 安徽省 / 福建省 / 江西省 / 山东省 / 河南省
 *   湖北省 / 湖南省 / 广东省 / 广西壮族自治区 / 海南省 / 重庆市 / 四川省 / 贵州省
 *   云南省 / 西藏自治区 / 陕西省 / 甘肃省 / 青海省 / 宁夏回族自治区 / 新疆维吾尔自治区
 *   台湾省 / 香港特别行政区 / 澳门特别行政区
 *
 * 示例（把注释解开、改成你自己的记录）：
 *
 *   {
 *     name: "浙江省",
 *     trips: [
 *       { date: "2024-07", city: "杭州", note: "第一次去西湖，下雨" },
 *       { date: "2025-03", city: "宁波", note: "吃海鲜" },
 *     ],
 *   },
 */
export const footprintConfig: FootprintConfig = {
	// 是否在导航栏中显示足迹入口
	enable: true,

	// 页面标题
	title: "足迹",

	// 页面描述
	description: "走过的地方",

	// 省份列表（为空时页面显示引导文案）
	provinces: [
		{ name: "浙江省", trips: [{ city: "义乌" }] },
		{ name: "广东省", trips: [{ city: "广州" }] },
		{ name: "江西省", trips: [{ city: "赣州" }] },
	],
};
