import {expect,it} from "vitest";
import {importCSV,ledgerCSV,parseMoney,summarize} from "./personal";
const header="日期,账户,分类,备注,金额\n";
it("keeps exact cents and computes balances per category",()=>{
  const source=header+'2026-01-03,现金,交通,"去程,车票",-12.30\n2026-01-04,现金,交通,,-0.01\n2026-01-05,现金,工资,,20';
  const entries=importCSV(source);
  expect(summarize(entries)).toEqual({income:2000,expense:1231,net:769,categories:[["交通",1231]]});
  expect(ledgerCSV(importCSV(ledgerCSV(entries)))).toBe(ledgerCSV(entries));
  expect(ledgerCSV([{...entries[0],memo:"=A1"}])).toContain("'=A1");
});
it("rejects malformed dates, missing columns and invalid numbers",()=>{
  for(const date of ["2026-02-29","not-a-date"])expect(()=>importCSV(header+date+",a,b,,2")).toThrow();
  expect(()=>importCSV(header+"2024-01-01,a,b,2")).toThrow();
  for(const text of ["1.001","-10","2e3","Infinity","", "1,000"])expect(()=>parseMoney(text)).toThrow();
});
