#!/bin/bash
Repoinfo=$(cat /etc/prd_info.ini |grep "Build=" | cut -d "=" -f2 | cut -d";" -f1)
REPO=${Repoinfo%*;*}
Modelinfo=$(cat /etc/prd_info.ini |grep "Model=" | cut -d "=" -f2 | cut -d";" -f1)
MODEL=${Modelinfo%*;*}
echo "__${REPO}__${MODEL}" > /proc/target_version

##UEP430x45476f8d11573c336244b124b181bc0f033a86b3ba85f7e37d69651368059fe01d24bbefee946ab403b9e7d1e584201f41a55a6c22e28490fc58c60c2805dee50a79c8989f9c71d3674a10e2c300680d28dbfa7e2ae016730466ffe08c02115192639942d649d73c054fa6f35762ab17a809e663a1ae05eca0d2ab81b2e4d04e5dc968c9ee7d00a45935a74b09866d1651f98ffe171efb5819ee6ccdb98874a192734908717992772c3dfa52eb40bf27f105ae6183f48622126f73409a87d2647657b320c2d3649c59822db5b0273821da824cede7d080916539069945536a8299aec4945bffd7a519162cc224d931602c792b2f36e15a2e16f8fe151d50c971AAACAg==:UEP