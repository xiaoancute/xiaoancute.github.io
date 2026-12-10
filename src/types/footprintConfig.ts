export interface FootprintTrip {
	/** 日期，格式 YYYY-MM 或 YYYY-MM-DD，可留空 */
	date?: string;
	/** 城市名 */
	city?: string;
	/** 一句话记录 */
	note?: string;
}

export interface FootprintProvince {
	/** 省级行政区名称，必须与地图数据一致，如「浙江省」 */
	name: string;
	/** 到访记录 */
	trips: FootprintTrip[];
}

export interface FootprintConfig {
	/** 是否在导航栏中显示足迹入口 */
	enable: boolean;
	title: string;
	description: string;
	provinces: FootprintProvince[];
}
