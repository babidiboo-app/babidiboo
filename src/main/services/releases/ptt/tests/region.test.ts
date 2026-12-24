import { describe, expect, it } from 'vitest'
import { parse } from '../index'

describe("Parsing region", () => {
    it("should detect the R5 region correctly", () => {
        const releaseName = "Welcome to New York 2014 R5 XviD AC3-SUPERFAST";

        expect(parse(releaseName)).toMatchObject({ region: "R5" });
    });
});
