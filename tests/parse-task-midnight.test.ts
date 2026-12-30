import test from "node:test";
import assert from "node:assert/strict";
import {parseTaskInput} from "../client/src/lib/parse-task";

const at=(text:string)=>{const t=parseTaskInput(text)!;return [t.hour,t.minute,t.date.getHours()];};

test("12 am is midnight and 12 pm stays noon",()=>{
 for(const text of ["Dormir a las 12 am","Dormir a las 12am","A LAS 12 AM dormir","Dormir a las 12 am."])assert.deepEqual(at(text),[0,0,0],text);
 assert.deepEqual(at("Dormir a las 12:30 am"),[0,30,0]);
 for(const text of ["Almorzar a las 12 pm","Almorzar a las 12"])assert.deepEqual(at(text),[12,0,12],text);
});

test("words that start with am, accents included, are not an hour marker",()=>{
 for(const text of ["Ver a las 12 América contra Atlas","A las 12 ampliar el presupuesto","A las 12 amárrate bien"])assert.equal(at(text)[0],12,text);
});

test("ranges and other hours keep their meaning",()=>{
 assert.equal(at("Reunión de 8 a 10 pm")[0],20);
 assert.equal(at("Llamar a las 5 pm")[0],17);
 assert.equal(at("Llamar a las 9 am")[0],9);
});
