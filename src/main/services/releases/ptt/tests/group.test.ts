import { describe, expect, it } from 'vitest'
import { parse } from '../index'

describe("Parsing group", () => {
    it("should detect the HD2 group correctly", () => {
        const releaseName = "Nocturnal Animals 2016 VFF 1080p BluRay DTS HEVC-HD2";

        expect(parse(releaseName)).toMatchObject({ group: "HD2" });
    });

    it("should detect the HDH group correctly", () => {
        const releaseName = "Gold 2016 1080p BluRay DTS-HD MA 5 1 x264-HDH";

        expect(parse(releaseName)).toMatchObject({ group: "HDH" });
    });

    it("should detect the YIFY group correctly", () => {
        const releaseName = "Hercules (2014) 1080p BrRip H264 - YIFY";

        expect(parse(releaseName)).toMatchObject({ group: "YIFY" });
    });

    it("should detect the YIFY group in brackets correctly", () => {
        const releaseName = "Hercules (2014) 1080p BrRip H264 - (YIFY)";

        expect(parse(releaseName)).toMatchObject({ group: "YIFY" });
    });

    it("should detect when there is no group", () => {
        const releaseName = "Western - L'homme qui n'a pas d'étoile-1955.Multi.DVD9";

        expect(parse(releaseName)).not.toHaveProperty("group");
    });
});
