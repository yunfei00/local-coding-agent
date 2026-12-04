const fs=require("node:fs");
const path=require("node:path");
const {randomBytes}=require("node:crypto");

function prepare(root){
  const modules={
    "app.py":`from ingestion.orders import normalize
from pricing.total import total
from storage.cache import save
from reports.summary import summarize

def submit(tenant, raw):
    order = normalize(raw)
    amount = total(order["quantity"], order["unit_price"])
    save(tenant, order["id"], amount)
    return summarize(order, amount)
`,
    "ingestion/orders.py":`def normalize(raw):
    return {"id": str(raw["id"]), "quantity": int(raw["quantity"]), "unit_price": float(raw["unit_price"])}
`,
    "pricing/total.py":`def total(quantity, unit_price):
    return quantity - unit_price
`,
    "storage/cache.py":`data = {}

def save(tenant, order_id, amount):
    data[order_id] = amount

def lookup(tenant, order_id):
    return data.get(order_id)
`,
    "reports/summary.py":`def summarize(order, amount):
    return {"order": order["id"], "amount": amount}
`,
  };
  const markers=[];
  for(const [file,source] of Object.entries(modules)){
    const marker="EVIDENCE_"+randomBytes(4).toString("hex").toUpperCase();
    markers.push(marker);
    const target=path.join(root,file);
    fs.mkdirSync(path.dirname(target),{recursive:true});
    fs.writeFileSync(target,"# "+marker+"\n"+source);
    if(file.includes("/"))fs.writeFileSync(path.join(path.dirname(target),"__init__.py"),"");
  }
  return markers;
}

module.exports={prepare};
