import { getProviders } from "./services.js";

export async function recommendations({location="",category=""}={}){
  return (await getProviders({location:location||undefined,category:category||undefined})).map(p=>{
    const locationMatch=location&&p.location.toLowerCase().includes(location.toLowerCase())?30:0;
    const ratingScore=p.rating/5*25;
    const availability=p.availability?.length?20:0;
    const experienceScore=Math.min((p.experience ?? 0)/10*10,10);
    const score=Math.round(locationMatch+ratingScore+availability+experienceScore);
    const experienceLabel=p.experience === null ? "experience not listed" : `${p.experience} years experience`;
    return {...p,recommendationScore:score,reason:`${locationMatch? "Location match, ":""}rated ${p.rating}/5, ${p.availability?.length||0} time slots, ${experienceLabel}`};
  }).sort((a,b)=>b.recommendationScore-a.recommendationScore);
}
